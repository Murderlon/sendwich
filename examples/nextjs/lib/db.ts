import type { StoredObject } from "sendwich/server";

export interface Attachment {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly size: number;
  readonly type: string;
  readonly caption: string;
}

export interface SupportRequest {
  readonly number: number;
  readonly subject: string;
  readonly message: string;
  readonly attachments: readonly Attachment[];
}

interface Db {
  readonly avatars: Map<string, StoredObject>;
  readonly appliedAvatars: Set<string>;
  readonly attachments: Map<string, Attachment>;
  readonly requests: SupportRequest[];
}

declare global {
  var sendwichDemoDb: Db | undefined;
}

globalThis.sendwichDemoDb ??= {
  appliedAvatars: new Set(),
  attachments: new Map(),
  avatars: new Map(),
  requests: [],
};

export const db = globalThis.sendwichDemoDb;
