export interface Received {
  readonly route: string;
  readonly name: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface ServerLog {
  readonly received: readonly Received[];
  readonly abortedPosts: number;
  readonly posts: number;
}
