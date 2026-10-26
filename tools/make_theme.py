"""Generates theme.css for the desktop app and the phone app: two neumorphic looks (dark, light) switched by html[data-theme].
   python tools/make_theme.py     ->  app/ui/theme.css and android/src/assets/www/theme.css
The base stylesheets (style.css / m.css) hold the structure; this file only re-colors surfaces and adds the raised/pressed shadows."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DARK = dict(
    name="dark", scheme="dark",
    vars="""--bg: #202126; --bg-soft: #1b1c20; --surface: #25262c; --surface-2: #2a2b32; --surface-3: #303139;
  --line: rgba(255, 255, 255, .06); --line-strong: rgba(255, 255, 255, .12);
  --fg: #e6e7ec; --muted: #9a9ca8; --muted-2: #6f717d;
  --accent: #f2503f; --accent-2: #3ccfa2; --accent-soft: rgba(242, 80, 63, .15); --mint-soft: rgba(60, 207, 162, .12);
  --danger: #ff5d73; --danger-soft: rgba(255, 93, 115, .12); --warn: #f0b35b; --shadow: 0 18px 50px rgba(0, 0, 0, .55);
  --nm-bg: #25262c; --nm-hi: rgba(255, 255, 255, .045); --nm-lo: rgba(0, 0, 0, .62); --nm-text: #e6e7ec; --nm-mute: #8f919d; --nm-acc-text: #f2503f;
  --nm-face: linear-gradient(145deg, #2c2d34, #212227); --nm-me: linear-gradient(145deg, #f8675f, #dc423d); --nm-me-text: #fff; --nm-me-time: rgba(255, 255, 255, .78);
  --nm-me-shadow: 4px 4px 11px rgba(0, 0, 0, .55), -2px -2px 7px var(--nm-hi); --nm-failed: #3a2a2d; --nm-failed-text: #ffb4b0; --nm-badge-text: #fff; --nm-badge-glow: rgba(242, 80, 63, .2);
  --nm-panel-sh: 10px 10px 26px rgba(0, 0, 0, .5), -6px -6px 18px rgba(255, 255, 255, .035), inset 0 1px 0 rgba(255, 255, 255, .05); --nm-focus: rgba(242, 80, 63, .6);
  --nm-rim: inset 0 1px 0 rgba(255, 255, 255, .05);""",
    page="#202126", modal_bg="rgba(14, 15, 18, .72)", toast_bg="#2a2b32", toast_sh="8px 8px 22px rgba(0, 0, 0, .55), -4px -4px 12px rgba(255, 255, 255, .03)",
    modal_sh="14px 14px 40px rgba(0, 0, 0, .6), -6px -6px 20px rgba(255, 255, 255, .03), inset 0 1px 0 rgba(255, 255, 255, .05)",
    primary_bg="var(--nm-face)", primary_text="#fff", primary_sh="var(--nm-raise-s), 0 0 0 1px rgba(242, 80, 63, .4), 0 0 14px rgba(242, 80, 63, .18)",
    primary_hover="var(--nm-face)", switch_on="linear-gradient(145deg, #f8675f, #dc423d)", knob="linear-gradient(145deg, #d9dbe3, #aeb1bd)", knob_sh="2px 2px 5px rgba(0,0,0,.5)",
    avatar_text="#e6e7ec", hues=("#a79bff", "#3ccfa2", "#f0b35b", "#ff7d8e"),
    seg_text="#fff", nav_active="#ff7a6b", tab_active="#ff7a6b", tab_icon="#f2503f", link="#ff7a6b", ok="#8fe3c8", danger_text="#ff8a9a", call_in="#ff9d90",
    warn_text="#f3cd93", warn_bg="rgba(240, 179, 91, .08)", dz_border="rgba(255, 255, 255, .18)", qr_bg="#f4f6fb", rail_sh="-8px 0 24px rgba(0, 0, 0, .45)", rail_bar="#f2503f",
    tabbar_sh="0 -8px 22px rgba(0, 0, 0, .5)", logo_sh="var(--nm-raise-s)", onboard_art=".2",
)
LIGHT = dict(
    name="light", scheme="light",
    vars="""--bg: #eceef2; --bg-soft: #e7e9ee; --surface: #eceef2; --surface-2: #f2f4f8; --surface-3: #e1e4ea;
  --line: rgba(120, 128, 150, .16); --line-strong: rgba(120, 128, 150, .3);
  --fg: #363a45; --muted: #737889; --muted-2: #9096a6;
  --accent: #f5a31a; --accent-2: #17a98a; --accent-soft: rgba(245, 163, 26, .16); --mint-soft: rgba(23, 169, 138, .12);
  --danger: #e0475b; --danger-soft: rgba(224, 71, 91, .1); --warn: #c98a1d; --shadow: 0 18px 50px rgba(120, 128, 150, .35);
  --nm-bg: #eceef2; --nm-hi: rgba(255, 255, 255, .95); --nm-lo: rgba(158, 166, 188, .55); --nm-text: #3b3f4a; --nm-mute: #8b90a0; --nm-acc-text: #e48a00;
  --nm-face: linear-gradient(145deg, #f8f9fc, #e4e7ed); --nm-me: linear-gradient(145deg, #ffd766, #ffb42a); --nm-me-text: #3d2c00; --nm-me-time: rgba(61, 44, 0, .65);
  --nm-me-shadow: 4px 4px 10px rgba(214, 150, 40, .45), -4px -4px 10px var(--nm-hi); --nm-failed: #fde9e7; --nm-failed-text: #a33; --nm-badge-text: #3d2c00; --nm-badge-glow: rgba(255, 185, 46, .22);
  --nm-panel-sh: 7px 7px 16px var(--nm-lo), -7px -7px 16px var(--nm-hi); --nm-focus: rgba(255, 185, 46, .65);
  --nm-rim: inset 0 0 0 transparent;""",
    page="#eceef2", modal_bg="rgba(236, 238, 242, .72)", toast_bg="#f5f6fa", toast_sh="8px 8px 20px rgba(120, 128, 150, .45), -6px -6px 16px #fff",
    modal_sh="14px 14px 34px rgba(120, 128, 150, .5), -10px -10px 26px rgba(255, 255, 255, .9)",
    primary_bg="linear-gradient(145deg, #ffd766, #ffb42a)", primary_text="#3d2c00", primary_sh="4px 4px 10px rgba(214, 150, 40, .45), -4px -4px 10px var(--nm-hi)",
    primary_hover="linear-gradient(145deg, #ffdd78, #ffbb3a)", switch_on="linear-gradient(145deg, #ffd766, #ffb42a)", knob="linear-gradient(145deg, #fff, #dfe2e8)", knob_sh="2px 2px 5px var(--nm-lo)",
    avatar_text="#b97200", hues=("#6f60e6", "#129a7e", "#c98213", "#d8394f"),
    seg_text="var(--fg)", nav_active="#c47a00", tab_active="#c47a00", tab_icon="#e48a00", link="#d98400", ok="#0f7d66", danger_text="#d8394f", call_in="#d98400",
    warn_text="#8a5a00", warn_bg="rgba(240, 179, 91, .16)", dz_border="rgba(120, 128, 150, .35)", qr_bg="#fff", rail_sh="-8px 0 20px var(--nm-lo)", rail_bar="#ffb42a",
    tabbar_sh="0 -8px 20px var(--nm-lo)", logo_sh="var(--nm-raise-s)", onboard_art=".12",
)


def scoped(prefix, rules):
    out = []
    for sel, body in rules:
        out.append(",\n".join(prefix + " " + p.strip() for p in sel.split(",")) + " { " + body + " }")
    return "\n".join(out)


def rules(T):
    RAISE = "box-shadow: var(--nm-raise-s), var(--nm-rim); border: 0;"
    h = T["hues"]
    return [
        (".panel, .setup-card, .onboard-card, .add-card, .mycard, .settings-card, .support-card, .me-card, .about-card", "background: var(--nm-bg); border: 0; box-shadow: var(--nm-raise), var(--nm-rim); backdrop-filter: none;"),
        (".identity-panel, .tip-panel", "background: var(--nm-bg);"),
        (".item, .quick-person, .choice, .me-chip, .net-pill, .recent-btn, .folder-btn, .pill, .code-block, .security-note, .hint-row", "background: var(--nm-face); " + RAISE),
        (".item:hover, .quick-person:hover, .choice:hover, .me-chip:hover, .folder-btn:hover", "background: var(--nm-face);"),
        (".item:active, .quick-person:active, .recent-btn:active", "box-shadow: var(--nm-press);"),
        (".btn, .icon-btn, .icon-action", "background: var(--nm-face); color: var(--fg); " + RAISE),
        (".btn:hover", "background: var(--nm-face);"),
        (".btn:active, .icon-btn:active", "box-shadow: var(--nm-press); transform: none;"),
        (".btn.primary, .btn.on, .fab", f"background: {T['primary_bg']}; color: {T['primary_text']}; box-shadow: {T['primary_sh']}; border: 0;"),
        (".btn.primary:hover, .btn.on:hover", f"background: {T['primary_hover']};"),
        (".btn.ghost", "background: var(--nm-face); border: 0;"),
        (".btn.danger", f"color: {T['danger_text']}; background: var(--nm-face);"),
        ("input, select, textarea, .search", "background: var(--nm-bg); border: 0; box-shadow: var(--nm-press); color: var(--fg);"),
        ("input:focus, textarea:focus, select:focus", "background: var(--nm-bg); box-shadow: var(--nm-press), 0 0 0 1.5px var(--nm-focus);"),
        (".search input", "box-shadow: none; background: none;"),
        (".switch span", "background: var(--nm-bg); border: 0; box-shadow: var(--nm-press);"),
        (".switch span::after", f"background: {T['knob']}; box-shadow: {T['knob_sh']};"),
        (".switch input:checked + span", f"background: {T['switch_on']}; border: 0;"),
        (".switch input:checked + span::after", "background: #fff;"),
        (".avatar", f"background: var(--nm-face); color: {T['avatar_text']}; border: 0; box-shadow: var(--nm-raise-s), var(--nm-rim);"),
        ('.avatar[data-hue="0"]', f"color: {h[0]};"), ('.avatar[data-hue="1"]', f"color: {h[1]};"), ('.avatar[data-hue="2"]', f"color: {h[2]};"), ('.avatar[data-hue="3"]', f"color: {h[3]};"),
        (".quick-person.add .avatar", "background: transparent; box-shadow: none; border: 1px dashed var(--line-strong);"),
        (".segmented", "background: var(--nm-bg); border: 0; box-shadow: var(--nm-press);"),
        (".seg.active", f"background: var(--nm-face); color: {T['seg_text']}; box-shadow: var(--nm-raise-s);"),
        (".setting-row, .summary-row, .fold, .share-box", "border-color: var(--line);"),
        (".settings-grid h3, .panel h3, h1, h2, h3", "color: var(--fg);"),
        (".nav button:hover", "background: transparent; color: var(--fg);"),
        (".nav button.active, .tabbar button.active", f"background: var(--nm-bg); box-shadow: var(--nm-press); color: {T['nav_active']};"),
        (".tabbar button.active .i", f"color: {T['tab_icon']};"),
        (".link, .restore summary, .fold summary, a", f"color: {T['link']};"),
        (".badge.off", "background: rgba(128, 134, 154, .14);"),
        (".net-pill.online, .security-note, .hint-row", f"color: {T['ok']};"),
        (".call-icon.in, .support-icon", f"color: {T['call_in']};"),
        (".call-icon.missed, .msg.err, .item .meta.err", f"color: {T['danger_text']};"),
        (".warn-box", f"color: {T['warn_text']}; background: {T['warn_bg']};"),
        (".drop-zone", f"border-color: {T['dz_border']};"),
        (".bar", "background: var(--nm-bg); box-shadow: var(--nm-press);"),
        (".qr-box", f"background: {T['qr_bg']}; box-shadow: var(--nm-press);"),
    ]


DESK = lambda T: [
    (".rail", f"background: var(--nm-bg); border-inline-start: 0; box-shadow: {T['rail_sh']}; backdrop-filter: none;"),
    (".nav button.active::before", f"background: {T['rail_bar']};"),
    (".brand-text span, .me-chip-text small", "color: var(--muted-2);"),
]
MOB = lambda T: [
    (".tabbar", f"background: var(--nm-bg); border-top: 0; box-shadow: {T['tabbar_sh']}; backdrop-filter: none;"),
    (".setup", "background: var(--nm-bg);"),
    (".mhead", "background: transparent;"),
]

OVERLAYS = '''
/* the screen-share / call views and the incoming-call screen keep the original dark video look in both themes (they sit over video) */
html[data-theme] :is(.session-view, .incoming, .call-hud, #session, #scanner, #incoming) { color-scheme: dark; --bg: #0a0b10; --bg-soft: #0e1017; --surface: #12141d; --surface-2: #181b26; --surface-3: #1f2331; --line: rgba(255, 255, 255, .075); --line-strong: rgba(255, 255, 255, .14); --fg: #f1f3f9; --muted: #8b93a9; --muted-2: #646c80; --accent: #7c6cff; --accent-2: #21d4a7; --accent-soft: rgba(124, 108, 255, .14); --mint-soft: rgba(33, 212, 167, .12); --danger: #ff5d73; --danger-soft: rgba(255, 93, 115, .12); color: var(--fg); }
html[data-theme] :is(.session-view, #session, #scanner) :is(.btn, .icon-btn, .pill) { background: rgba(255, 255, 255, .06); box-shadow: none; color: var(--fg); }
html[data-theme] :is(.session-view, #session, #scanner) .btn.primary { background: linear-gradient(135deg, #8d7dff, #6a58f5); color: #fff; }
html[data-theme] :is(.session-view, #session, #scanner) .btn.danger { background: var(--danger-soft); color: #ff8a9a; }
html[data-theme] :is(.session-view, #session, #scanner) :is(.session-bar, .session-toolbar, #bar) { background: rgba(10, 11, 16, .9); }
'''


def head(T, wall):
    t = T["name"]
    return f'''/* Theme: {t}. html[data-theme="{t}"] */
html[data-theme="{t}"] {{
  color-scheme: {T["scheme"]};
  --nm-wall: url("{wall}chat-bg-{t}.jpg");
  {T["vars"]}
}}
html[data-theme="{t}"] body {{ background: {T["page"]}; background-image: none; color: var(--fg); }}
html[data-theme="{t}"] body::before {{ display: none; }}
html[data-theme="{t}"] .modal-root {{ background: {T["modal_bg"]}; }}
html[data-theme="{t}"] .modal {{ background: var(--nm-bg); border: 0; box-shadow: {T["modal_sh"]}; }}
html[data-theme="{t}"] .toast {{ background: {T["toast_bg"]}; color: var(--fg); border: 0; box-shadow: {T["toast_sh"]}; }}
html[data-theme="{t}"] .onboard-art span {{ opacity: {T["onboard_art"]}; }}
html[data-theme="{t}"] .logo-badge {{ box-shadow: {T["logo_sh"]}; }}
'''


def build(desktop):
    out = ["/* Generated by tools/make_theme.py: do not edit by hand. Loaded after the main stylesheet. */\n"]
    for T in (DARK, LIGHT):
        prefix = f'html[data-theme="{T["name"]}"]' + (" body:not(.in-session)" if desktop else "")
        out.append(head(T, "/ui/" if desktop else ""))
        out.append(scoped(prefix, rules(T) + (DESK(T) if desktop else MOB(T))))
        out.append("")
    out.append(OVERLAYS)
    return "\n".join(out)


if __name__ == "__main__":
    open(os.path.join(ROOT, "app", "ui", "theme.css"), "w", encoding="utf-8").write(build(True))
    open(os.path.join(ROOT, "android", "src", "assets", "www", "theme.css"), "w", encoding="utf-8").write(build(False))
    print("theme.css written")
