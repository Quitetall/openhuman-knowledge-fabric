export interface ConfigureIo {
  out?(line: string): void;
  err?(line: string): void;
  fetch?: typeof fetch;
}
/** The command, with its arguments, environment and output injectable; resolves to the exit status. */
export function main(
  argv?: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
  io?: ConfigureIo,
): Promise<number>;
