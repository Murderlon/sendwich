export interface SavedAttachment {
  readonly ticketId: string;
  readonly key: string;
  readonly size: number;
}

export const saved = {
  attachments: new Array<SavedAttachment>(),
  avatar: { url: "" },
};
