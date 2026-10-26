export type Role = "host" | "controller";

// Client -> server
export type ClientMsg =
  | { t: "hello"; role: Role; secret?: string; sessionId?: string; token?: string; lastSeq?: number }
  | { t: "data"; payload: unknown; reliable: boolean }
  | { t: "ack"; seq: number }
  | { t: "pong" };

// Server -> client
export type ServerMsg =
  | { t: "welcome"; sessionId: string; token: string; role: Role; resumed: boolean }
  | { t: "data"; seq: number; payload: unknown } // seq > 0 for reliable, 0 for volatile
  | { t: "peer"; state: "up" | "down"; fresh?: boolean }
  | { t: "ping" }
  | { t: "error"; reason: string };
