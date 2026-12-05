/** Worker count for the unit suite given the host's cores and load averages. */
export declare function planVitestWorkers(cores: number, load1min: number, load5min: number): number;
/**
 * The `maxWorkers` value vitest.config.ts should set, or `undefined` when the
 * invocation made an explicit worker/pool choice that Vitest must honour.
 */
export declare function configuredMaxWorkers(input: {
    cores: number;
    load1min: number;
    load5min: number;
    argv: readonly string[];
    env: Readonly<Record<string, string | undefined>>;
}): number | undefined;
