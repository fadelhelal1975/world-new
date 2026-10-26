// One RTCPeerConnection per remote session: screen video (host -> controller), voice and camera both ways,
// and two data channels: "ctl" (input, ordered) and "ft" (file transfer). Negotiation uses the "perfect
// negotiation" pattern (controller is polite) so either side can add a call at any time without glare.
// Network changes: ICE is restarted automatically; signaling (resumable) carries the new offer.
const ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

class RtcLink {
  static iceServers = ICE;   // replaced at startup with the hub's STUN/TURN list when one is available
  // Generations: the host stamps every message with its link id (gen). The controller follows the host's gen
  // (a new gen means the host started a fresh connection) and stamps its replies with to=gen, so the host can
  // drop anything addressed to an older connection.
  constructor({ role, signal, onTrack, onState, onMessage, remoteGen }) {
    Object.assign(this, { role, signal, onTrack, onState, onMessage });
    this.gen = Math.random().toString(36).slice(2, 10);
    this.remoteGen = remoteGen || null;
    this.polite = role === "controller";
    this.makingOffer = false; this.ignoreOffer = false;
    this.kinds = {};       // remote stream id -> "screen" | "mic" | "camera"
    this.local = {};       // kind -> { stream, senders: [] }
    this.stats = {};
    this.trace = [];   // short event log, shown in the test report and handy when a connection misbehaves
    this._t0 = performance.now();
    this.pc = new RTCPeerConnection({ iceServers: RtcLink.iceServers && RtcLink.iceServers.length ? RtcLink.iceServers : ICE });
    this.ch = {};
    // Only the host creates the channels up front. Creating them here on the polite side makes it send its own
    // offer that collides with the host's (an endless offer/answer loop), so the controller creates the same
    // negotiated channels right after it has applied the host's first offer.
    if (role === "host") this._makeChannels();
    this.pc.onnegotiationneeded = async () => {
      this._tr("negotiationneeded");
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        this._sig({ k: "rtc", desc: this.pc.localDescription });
      } catch (e) { console.warn("negotiation", e); } finally { this.makingOffer = false; }
    };
    this.pc.onicecandidate = (e) => { if (e.candidate) this._sig({ k: "rtc", cand: e.candidate }); };
    this.pc.ontrack = (e) => {
      const sid = e.streams[0] ? e.streams[0].id : "";
      this.onTrack({ track: e.track, stream: e.streams[0], kind: this.kinds[sid] || e.track.kind });
    };
    this.pc.oniceconnectionstatechange = () => {
      const s = this.pc.iceConnectionState;
      clearTimeout(this._discTimer);
      if (s === "failed") this.restart();
      else if (s === "disconnected") this._discTimer = setTimeout(() => {
        if (this.pc.iceConnectionState === "disconnected") this.restart();
      }, 3000);
      this._state();
    };
    this.pc.onconnectionstatechange = () => this._state();
    this._statsTimer = setInterval(() => this._collect(), 2000);
  }

  _localKinds() {
    const k = {};
    for (const [kind, l] of Object.entries(this.local)) k[l.stream.id] = kind;
    return k;
  }
  _tr(e) { if (this.trace.length < 60) this.trace.push(Math.round(performance.now() - this._t0) + "ms " + e + " [" + this.pc.signalingState + "]"); if (this.trace.length > 60) this.trace.length = 60; }
  _makeChannels() {
    if (this.ch.ctl) return;
    this.ch = {
      ctl: this.pc.createDataChannel("ctl", { negotiated: true, id: 0, ordered: true }),
      ft: this.pc.createDataChannel("ft", { negotiated: true, id: 1, ordered: true }),
    };
    for (const [name, dc] of Object.entries(this.ch)) {
      dc.onmessage = (e) => this.onMessage(JSON.parse(e.data), name);
      dc.onopen = dc.onclose = () => this._state();
    }
  }
  _sig(m) {
    this._tr("send " + (m.desc ? m.desc.type : m.cand ? "cand" : m.k));
    if (m.desc) m.kinds = this._localKinds(); // a peer that joined late still learns which stream is the screen
    if (this.role === "host") m.gen = this.gen; else m.to = this.remoteGen;
    this.signal.send(m, true);
  }
  _state() { this.onState && this.onState(this.connected, this.pc.connectionState); }
  get connected() { return ["connected", "completed"].includes(this.pc.iceConnectionState); }

  // ---- signaling from the peer ----
  async handle(m) {
    if (m.k === "rtc-meta") { this.kinds[m.stream] = m.kind; return; }
    if (m.kinds) Object.assign(this.kinds, m.kinds);
    this._tr("recv " + (m.desc ? m.desc.type : m.cand ? "cand" : m.k));
    try {
      if (m.desc) {
        const collision = m.desc.type === "offer" && (this.makingOffer || this.pc.signalingState !== "stable");
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) { this._tr("ignored colliding offer"); return; }
        await this.pc.setRemoteDescription(m.desc);
        if (m.desc.type === "offer") {
          this._makeChannels();
          await this.pc.setLocalDescription();
          this._sig({ k: "rtc", desc: this.pc.localDescription });
        }
      } else if (m.cand) {
        try { await this.pc.addIceCandidate(m.cand); } catch (e) { if (!this.ignoreOffer) console.warn(e); }
      }
    } catch (e) { console.warn("rtc signal", e); }
  }

  setIce(servers) {
    if (!servers || !servers.length || this.pc.signalingState === "closed") return;
    try { this.pc.setConfiguration({ iceServers: servers }); this._tr("ice " + servers.length + " server groups"); } catch (e) {}
  }

  restart() {
    if (this.pc.signalingState === "closed") return;
    this.pc.restartIce(); // fires negotiationneeded with an ICE-restart offer
  }

  // ---- media ----
  _announce(stream, kind) { this._sig({ k: "rtc-meta", stream: stream.id, kind }); }

  async addScreen(stream) {
    const track = stream.getVideoTracks()[0];
    track.contentHint = "detail"; // keep text sharp: prefer resolution over frame rate
    this._announce(stream, "screen");
    const tr = this.pc.addTransceiver(track, {
      direction: "sendonly", streams: [stream],
      sendEncodings: [{ maxBitrate: 8_000_000, maxFramerate: 30 }],
    });
    const caps = RTCRtpSender.getCapabilities && RTCRtpSender.getCapabilities("video");
    if (caps && tr.setCodecPreferences) { // hardware H.264 first (Intel Quick Sync here), then the rest
      const h264 = caps.codecs.filter((c) => /h264/i.test(c.mimeType));
      const rest = caps.codecs.filter((c) => !/h264/i.test(c.mimeType));
      try { tr.setCodecPreferences([...h264, ...rest]); } catch (e) { /* keep defaults */ }
    }
    try {
      const p = tr.sender.getParameters();
      p.degradationPreference = "maintain-resolution";
      await tr.sender.setParameters(p);
    } catch (e) { /* not all fields supported */ }
    this.local.screen = { stream, senders: [tr.sender] };
  }

  async addMedia(kind, stream) { // kind: "mic" | "camera"
    await this.removeMedia(kind);
    this._announce(stream, kind);
    // A fresh transceiver per track. addTrack() would reuse the video transceiver that carries the peer's screen,
    // whose direction on the other side is send-only, so the camera would never be accepted (0 frames sent).
    this.local[kind] = { stream, senders: stream.getTracks().map((t) => this.pc.addTransceiver(t, { direction: "sendonly", streams: [stream] }).sender) };
  }

  async removeMedia(kind) {
    const l = this.local[kind];
    if (!l) return;
    l.senders.forEach((s) => { try { this.pc.removeTrack(s); } catch (e) {} });
    l.stream.getTracks().forEach((t) => t.stop());
    delete this.local[kind];
  }

  // Reorder the codecs this side advertises for incoming video, e.g. preferCodec("VP8"). The sender follows the order of
  // the answer, so a receiver that cannot decode H.264 well (many phones) can ask for another codec, then restart().
  preferCodec(name) {
    const caps = typeof RTCRtpReceiver !== "undefined" && RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities("video");
    if (!caps) return false;
    const re = new RegExp(name, "i");
    const first = caps.codecs.filter((c) => re.test(c.mimeType)), rest = caps.codecs.filter((c) => !re.test(c.mimeType));
    let n = 0;
    for (const tr of this.pc.getTransceivers()) {
      if (tr.receiver && tr.receiver.track && tr.receiver.track.kind === "video" && tr.direction !== "sendonly" && tr.setCodecPreferences) {
        try { tr.setCodecPreferences([...first, ...rest]); n++; } catch (e) { /* unsupported order */ }
      }
    }
    return n > 0;
  }

  // Safety number: hash of both DTLS certificate fingerprints. Both people see the same digits unless something in the
  // middle (e.g. the signaling server) swapped a fingerprint, so reading it out loud proves the call is really end to end.
  async safetyNumber() {
    const fp = (d) => { const m = d && d.sdp && d.sdp.match(/a=fingerprint:\S+ ([0-9A-Fa-f:]+)/); return m ? m[1].toUpperCase() : null; };
    const a = fp(this.pc.localDescription), b = fp(this.pc.remoteDescription);
    if (!a || !b) return null;
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode([a, b].sort().join("|")));
    const u = new Uint8Array(buf); let out = [];
    for (let i = 0; i < 6; i++) out.push(String(((u[i * 2] << 8) | u[i * 2 + 1]) % 10000).padStart(4, "0"));
    return out.join(" ");
  }

  // ---- data ----
  send(channel, obj) {
    const dc = this.ch[channel];
    if (!dc || dc.readyState !== "open" || dc.bufferedAmount > 8 * 1024 * 1024) return false;
    dc.send(JSON.stringify(obj));
    return true;
  }

  // ---- stats for the status bar and tests ----
  async _collect() {
    if (this.pc.connectionState === "closed") return;
    const r = await this.pc.getStats();
    const s = { t: Date.now() };
    const codecs = {};
    r.forEach((x) => { if (x.type === "codec") codecs[x.id] = x.mimeType; });
    r.forEach((x) => {
      if (x.type === "inbound-rtp" && x.kind === "video" && (x.framesDecoded || 0) >= (s.inFrames || 0)) {
        s.inFrames = x.framesDecoded; s.inW = x.frameWidth; s.inH = x.frameHeight; s.inFps = x.framesPerSecond;
        s.inCodec = codecs[x.codecId]; s.inBytes = x.bytesReceived; s.decoder = x.decoderImplementation;
      }
      if (x.type === "inbound-rtp" && x.kind === "audio") { s.audioIn = x.packetsReceived; s.audioLevel = x.audioLevel; this.audioMax = Math.max(this.audioMax || 0, x.audioLevel || 0); }
      if (x.type === "outbound-rtp" && x.kind === "video" && (x.framesEncoded || 0) >= (s.outFrames || 0)) {
        s.outFrames = x.framesEncoded; s.outW = x.frameWidth; s.outH = x.frameHeight; s.outFps = x.framesPerSecond;
        s.outCodec = codecs[x.codecId]; s.encoder = x.encoderImplementation; s.hwEncoder = x.powerEfficientEncoder;
        s.outBytes = x.bytesSent; s.limit = x.qualityLimitationReason;
      }
      if (x.type === "outbound-rtp" && x.kind === "audio") s.audioOut = x.packetsSent;
      if (x.type === "remote-inbound-rtp" && x.kind === "video") { s.lossFrac = x.fractionLost; s.jitter = x.jitter; s.rttRemote = x.roundTripTime; }
      if (x.type === "candidate-pair" && x.nominated && x.state === "succeeded") {
        s.rtt = x.currentRoundTripTime;
        const lc = r.get(x.localCandidateId), rc = r.get(x.remoteCandidateId);
        s.path = lc && rc ? `${lc.candidateType}/${rc.candidateType}` : "";
      }
    });
    const prev = this.stats;
    if (prev.t) {
      const dt = (s.t - prev.t) / 1000;
      if (s.inBytes != null && prev.inBytes != null) s.inKbps = Math.round(((s.inBytes - prev.inBytes) * 8) / dt / 1000);
      if (s.outBytes != null && prev.outBytes != null) s.outKbps = Math.round(((s.outBytes - prev.outBytes) * 8) / dt / 1000);
    }
    this.stats = s;
    if (this.onStats) { try { this.onStats(s); } catch (e) { /* a UI hook must not stop sampling */ } }
  }

  close(keepStream) { // keepStream: a capture the caller will reuse (the host's screen)
    clearInterval(this._statsTimer);
    for (const k of Object.keys(this.local)) {
      if (this.local[k].stream !== keepStream) this.local[k].stream.getTracks().forEach((t) => t.stop());
    }
    this.local = {};
    this.pc.close();
  }
}
