/**
 * The skills over MCP in a real Claude Code, start to end.
 *
 *   ARCMIRA_KEY=arc_sk_... node --experimental-strip-types scripts/claude-code-skills.ts [mcp-url]
 *
 * Claude Code lists a server's skills only in an interactive session signed in to a Claude subscription (Pro, Max,
 * Team or Enterprise) with no custom ANTHROPIC_BASE_URL or ANTHROPIC_AUTH_TOKEN. Print mode (`-p`) and API billing turn
 * them off. So this starts `claude` in a terminal of its own, twice, and reads its debug log:
 *
 * 1. With the Claude Code plugin's header, the server must serve no skills.
 * 2. Without it, Claude Code must list every skill in this checkout, then load one when the prompt asks for it.
 *
 * The second run sends one short prompt, so it uses a little of the subscription. Run it from a folder Claude Code
 * already trusts. CLAUDE_BIN names the binary (default `claude`), and CLAUDE_CONFIG_DIR picks the signed-in config as
 * usual. The key reaches Claude Code only through its environment, so it is never written to disk or printed.
 * ARCMIRA_CC_SCREEN=1 prints the end of each session's screen, for a run that fails.
 * Exit 1 on any failure, 2 when Claude Code is not set up for skills.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SKILLS } from '../src/mcp-skills.ts';
import { FILE_SKILLS_HEADER } from '../src/server.ts';

const url = process.argv[2] ?? 'https://mcp.arcmira.com/mcp';
const claude = process.env.CLAUDE_BIN ?? 'claude';
const SKILL = 'find-quotes';
if (!process.env.ARCMIRA_KEY) {
  console.error('Set ARCMIRA_KEY to an Arcmira account key.');
  process.exit(2);
}
for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
  if (process.env[name]) {
    console.error(`${name} is set, and Claude Code turns MCP skills off with it. Unset it and sign in with a Claude subscription.`);
    process.exit(2);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'arcmira-cc-skills-'));
let failed = false;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed = true;
  console.log(`${(ok ? 'ok' : 'FAIL').padEnd(5)} ${label}${detail ? `  ${detail}` : ''}`);
}

/**
 * Runs argv in a pseudo-terminal of its own, 160 by 50, and relays its output and our input. Python's pty module does
 * this the same way on macOS and Linux, where script(1) refuses an input that is not a terminal.
 */
const PTY = `
import fcntl, os, pty, select, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 160, 0, 0))
    os.execvp(sys.argv[1], sys.argv[1:])
while True:
    ready, _, _ = select.select([fd, 0], [], [])
    try:
        if fd in ready:
            data = os.read(fd, 65536)
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 1024)
            if not data:
                break
            os.write(fd, data)
    except OSError:
        break
`;

const connected = (log: string) => /MCP server "arcmira": Connection established/.test(log);
const listed = (log: string) => /MCP server "arcmira": Found (\d+) skills via skills\/list/.exec(log);

/**
 * Starts Claude Code with only this server, and stops it `grace` seconds after `done` is true of its debug log, or after
 * `seconds`. A prompt is typed once the server's skills are listed: one given on the command line runs before they are.
 */
async function session(name: string, headers: Record<string, string>, prompt: string | null, done: (log: string) => boolean, seconds: number, grace = 0): Promise<string> {
  const config = join(dir, `${name}.mcp.json`);
  const debug = join(dir, `${name}.debug.txt`);
  writeFileSync(config, JSON.stringify({ mcpServers: { arcmira: { type: 'http', url, headers: { Authorization: 'Bearer ${ARCMIRA_KEY}', ...headers } } } }));
  const argv = [claude, '--strict-mcp-config', '--mcp-config', config, '--no-chrome', '--debug-file', debug, '--debug', 'mcp,skills'];
  const child = spawn('python3', ['-I', '-c', PTY, ...argv], { env: { ...process.env, TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let screen = '';
  let trusted = true;
  child.stdout.on('data', (chunk: Buffer) => {
    // Escape and ANSI codes dropped, and the spaces Claude Code's renderer moves with cursor jumps instead of printing.
    screen = (screen + chunk.toString('utf8').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\s/g, '')).slice(-4000);
    if (/trustthisfolder|Doyoutrust/i.test(screen)) trusted = false;
  });
  child.stderr.resume();
  const log = () => (existsSync(debug) ? readFileSync(debug, 'utf8') : '');
  const deadline = Date.now() + seconds * 1000;
  const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  let typed = false;
  while (Date.now() < deadline && trusted && !done(log())) {
    if (prompt !== null && !typed && listed(log()) !== null) {
      typed = true;
      await sleep(3);
      child.stdin.write(prompt);
      await sleep(1);
      child.stdin.write('\r');
    }
    await sleep(1);
  }
  if (trusted && grace > 0) await sleep(grace);
  child.stdin.write('\x03');
  child.stdin.write('\x03');
  await sleep(1.5);
  child.kill('SIGKILL');
  if (process.env.ARCMIRA_CC_SCREEN) console.error(screen.slice(-1500));
  if (!trusted) {
    console.error('Claude Code asked whether to trust this folder. Run `claude` here once, trust it, and run this again.');
    rmSync(dir, { recursive: true, force: true });
    process.exit(2);
  }
  return log();
}

try {
  // Claude Code lists a server's skills right after it connects, so 15 seconds after is long enough to see none.
  const plugin = await session('plugin', { [FILE_SKILLS_HEADER]: 'files' }, null, connected, 90, 15);
  check('Claude Code connected with the plugin header', connected(plugin));
  check('the plugin header lists no MCP skills', connected(plugin) && Number(listed(plugin)?.[1] ?? 0) === 0);

  const prompt = `Load the arcmira:${SKILL} skill with the Skill tool. Call no other tool. Then reply in one sentence: what does its first step say to do?`;
  const loaded = new RegExp(`MCP server "arcmira": Loaded MCP skill '${SKILL}'`);
  const served = await session('served', {}, prompt, (log) => loaded.test(log), 240);
  if (!connected(served)) {
    console.error('Claude Code never connected to the server. Is it signed in, and is the key valid?');
  }
  const found = listed(served);
  check('Claude Code lists every skill in this checkout', Number(found?.[1]) === SKILLS.length, `${found?.[1] ?? 'none'} listed, ${SKILLS.length} here`);
  if (connected(served) && found === null) {
    console.error('No skills were listed. Claude Code turns them off under API billing, print mode, a custom ANTHROPIC_BASE_URL, or an org policy that cannot load.');
  }
  check(`Claude Code loaded arcmira:${SKILL} from the server`, loaded.test(served));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
