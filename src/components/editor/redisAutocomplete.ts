import type {
  Completion,
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";

export interface RedisCommandMeta {
  name: string;
  detail: string;
  apply?: string;
}

export const REDIS_COMMANDS: RedisCommandMeta[] = [
  { name: "PING", detail: "Health check" },
  { name: "ECHO", detail: "Echo message" },
  { name: "GET", detail: "GET key" },
  { name: "MGET", detail: "MGET key [key ...]" },
  { name: "SET", detail: "SET key value [EX seconds | PX ms]" },
  { name: "DEL", detail: "DEL key [key ...]" },
  { name: "UNLINK", detail: "Async UNLINK key [key ...]" },
  { name: "EXISTS", detail: "EXISTS key [key ...]" },
  { name: "EXPIRE", detail: "EXPIRE key seconds" },
  { name: "PEXPIRE", detail: "PEXPIRE key milliseconds" },
  { name: "PERSIST", detail: "PERSIST key" },
  { name: "TTL", detail: "TTL key (seconds)" },
  { name: "PTTL", detail: "PTTL key (ms)" },
  { name: "TYPE", detail: "TYPE key" },
  { name: "SCAN", detail: "SCAN cursor [MATCH pattern] [COUNT count]" },
  { name: "HGET", detail: "HGET key field" },
  { name: "HSET", detail: "HSET key field value" },
  { name: "HGETALL", detail: "HGETALL key" },
  { name: "HMGET", detail: "HMGET key field [field ...]" },
  { name: "HDEL", detail: "HDEL key field [field ...]" },
  { name: "HLEN", detail: "HLEN key" },
  { name: "HSCAN", detail: "HSCAN key cursor [MATCH pattern] [COUNT count]" },
  { name: "LPUSH", detail: "LPUSH key element [element ...]" },
  { name: "RPUSH", detail: "RPUSH key element [element ...]" },
  { name: "LRANGE", detail: "LRANGE key start stop" },
  { name: "LLEN", detail: "LLEN key" },
  { name: "LSET", detail: "LSET key index element" },
  { name: "LREM", detail: "LREM key count element" },
  { name: "SADD", detail: "SADD key member [member ...]" },
  { name: "SREM", detail: "SREM key member [member ...]" },
  { name: "SMEMBERS", detail: "SMEMBERS key" },
  { name: "SCARD", detail: "SCARD key" },
  { name: "SSCAN", detail: "SSCAN key cursor [MATCH pattern] [COUNT count]" },
  { name: "ZADD", detail: "ZADD key score member" },
  { name: "ZREM", detail: "ZREM key member [member ...]" },
  { name: "ZRANGE", detail: "ZRANGE key start stop [WITHSCORES]" },
  { name: "ZSCORE", detail: "ZSCORE key member" },
  { name: "ZCARD", detail: "ZCARD key" },
  { name: "ZSCAN", detail: "ZSCAN key cursor [MATCH pattern] [COUNT count]" },
  { name: "XADD", detail: "XADD key * field value" },
  { name: "XRANGE", detail: "XRANGE key start end [COUNT count]" },
  { name: "XLEN", detail: "XLEN key" },
  { name: "XDEL", detail: "XDEL key id [id ...]" },
  { name: "INFO", detail: "INFO [section]" },
  { name: "DBSIZE", detail: "Key count in selected DB" },
  { name: "SELECT", detail: "SELECT index" },
  { name: "MEMORY", detail: "MEMORY USAGE key" },
  { name: "CONFIG", detail: "CONFIG GET parameter" },
  { name: "FLUSHDB", detail: "Destructive: clear current DB" },
  { name: "FLUSHALL", detail: "Destructive: clear all DBs" },
];

const REDIS_FLAGS: Array<{ label: string; detail: string }> = [
  { label: "MATCH", detail: "SCAN glob pattern" },
  { label: "COUNT", detail: "Batch size hint" },
  { label: "WITHSCORES", detail: "Include ZSET scores" },
  { label: "EX", detail: "Expiry in seconds" },
  { label: "PX", detail: "Expiry in milliseconds" },
  { label: "NX", detail: "Only if key does not exist" },
  { label: "XX", detail: "Only if key exists" },
  { label: "KEEPTTL", detail: "Retain existing TTL" },
  { label: "USAGE", detail: "MEMORY USAGE subcommand" },
];

export function getRedisCompletionsAt(
  docText: string,
  pos: number,
): CompletionResult | null {
  const lineStart = docText.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const beforeOnLine = docText.slice(lineStart, pos);
  const wordMatch = /[A-Za-z_]*$/.exec(beforeOnLine);
  const word = wordMatch?.[0] ?? "";
  const from = pos - word.length;
  const prefixBeforeWord = beforeOnLine.slice(0, beforeOnLine.length - word.length);
  const isFirstToken = prefixBeforeWord.trim().length === 0;

  if (!word && !prefixBeforeWord.endsWith(" ")) {
    return null;
  }

  const options: Completion[] = isFirstToken
    ? REDIS_COMMANDS.map((cmd) => ({
        label: cmd.name,
        type: "keyword",
        detail: cmd.detail,
        boost: 2,
      }))
    : REDIS_FLAGS.map((flag) => ({
        label: flag.label,
        type: "keyword",
        detail: flag.detail,
      }));

  return {
    from,
    options,
    validFor: /^[A-Za-z_]*$/,
  };
}

export function createRedisAutocompleteSource() {
  return (context: CompletionContext): CompletionResult | null =>
    getRedisCompletionsAt(context.state.doc.toString(), context.pos);
}
