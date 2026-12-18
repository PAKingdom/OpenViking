// Resolve the DSH peer at the host. Keep credentials outside node_modules.
import {homedir} from 'node:os';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {setup} from './dist/dsh.mjs';
import {deliver,nativeRecall} from './dist/client.mjs';
export function apply(ctx) {
  const env = JSON.parse(readFileSync(join(homedir(), '.ovq-client', 'private', 'dsh.json'),'utf8'));
  setup(ctx, turn => deliver(turn, env), (agent, session, query) => nativeRecall(agent, session, query, env), {env, createUserMessage});
}
