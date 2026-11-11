// Protocol fixture only. It never calls a provider or executes the requested command.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const metadata = () => JSON.parse(readFileSync(process.env.FIXTURE_METADATA, 'utf8'));
const log = value => appendFileSync(process.env.FIXTURE_LOG, `${JSON.stringify(value)}\n`);
log({ fixture: true, argv: process.argv.slice(2), billingOverridesPresent: Object.keys(process.env).filter(name => /^(OPENAI_|ANTHROPIC_|CODEX_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)/.test(name)) });
if (process.argv.includes('auth')) {
  if (process.argv.includes('status')) console.log(JSON.stringify({ authMethod: metadata().authMethod ?? 'claude.ai' }));
  process.exit(0);
}
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
let threadId = '', turnId = '', requested = false;
function completed(allowed) {
  send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'message_fixture', delta: 'Protocol fixture ' } });
  send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'message_fixture', delta: allowed ? 'allowed.' : 'denied.' } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: metadata().turnStatus ?? 'completed', items: [] } } });
}
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line); log(request);
  const response = result => send({ id: request.id, result });
  if (request.method === 'initialize') response({ userAgent: 'protocol-fixture' });
  else if (request.method === 'account/read') { const account = metadata(); response({ account: Object.hasOwn(account, 'account') ? account.account : { type: 'chatgpt', email: 'fixture@example.test', planType: 'pro' }, requiresOpenaiAuth: false }); }
  else if (request.method === 'model/list') response({ data: [{ id: 'fixture-codex', model: 'fixture-codex' }], nextCursor: null });
  else if (request.method === 'account/login/start') response({ type: 'chatgpt', loginId: 'fixture_login', authUrl: metadata().authUrl ?? 'https://auth.openai.com/authorize?state=fixture' });
  else if (request.method === 'account/logout') response({});
  else if (request.method === 'thread/start' || request.method === 'thread/resume') {
    threadId = request.params.threadId ?? randomUUID(); response({ thread: { id: threadId } });
  } else if (request.method === 'turn/start') {
    turnId = randomUUID(); response({ turn: { id: turnId } });
    const content = request.params.input[0].text;
    if (content.includes('no-permission')) completed(true);
    else {
      requested = true;
      const method = content.includes('file-permission') ? 'item/fileChange/requestApproval' : content.includes('unknown-permission') ? 'item/unsupported/requestApproval' : 'item/commandExecution/requestApproval';
      send({ id: 900, method, params: { threadId, turnId, itemId: 'fixture_item', command: 'fixture-command --does-not-execute', cwd: request.params.cwd ?? '/fixture', grantRoot: '/fixture/file.txt', reason: 'Protocol fixture approval' } });
    }
  } else if (request.id === 900 && requested) {
    requested = false; completed(request.result?.decision === 'accept');
  } else if (request.method === 'turn/interrupt') response({});
});
