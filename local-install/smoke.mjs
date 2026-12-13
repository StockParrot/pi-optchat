// Load the real OptChat extension in an isolated, credential-free RPC session.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const app = resolve(process.argv[2]);
const temporary = mkdtempSync(join(tmpdir(), 'optchatpi-smoke-'));
const cli = join(app, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');
const extension = join(app, 'node_modules/pi-optchat');
// Do not inherit API keys, real home directories or profile selectors into this test.
const env = {
    PATH: process.env.PATH, HOME: temporary, TERM: 'dumb',
    PI_CODING_AGENT_DIR: join(temporary, 'agent'), OPTCHAT_HOME: join(temporary, 'optchat'),
    PI_OFFLINE: '1', PI_TELEMETRY: '0',
};
try {
    const version = execFileSync(process.execPath, [cli, '--version'], { cwd: temporary, env, encoding: 'utf8' });
    assert.match(version, /\d+\.\d+\.\d+/);
    await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cli, '--mode', 'rpc', '--no-session', '--extension', extension], {
            cwd: temporary, env, stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stderr = '';
        let checked = false;
        let failure;
        const timer = setTimeout(() => { failure = new Error(`RPC smoke timed out: ${stderr}`); child.kill('SIGKILL'); }, 60_000);
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', error => { clearTimeout(timer); reject(error); });
        const lines = createInterface({ input: child.stdout });
        lines.on('line', line => {
            try {
                const response = JSON.parse(line);
                if (response.type === 'extension_error') throw new Error(JSON.stringify(response));
                if (response.id !== 'commands') return;
                assert.equal(response.success, true);
                assert.ok(response.data.commands.some(command => command.name === 'optchat'), 'OptChat command missing');
                assert.ok(response.data.commands.some(command => command.name === 'backtrack'), 'Local /backtrack command missing');
                assert.ok(response.data.commands.some(command => command.name === 'unified-exec-sessions'), 'Embedded execution extension missing');
                checked = true;
                child.stdin.end();
            } catch (error) { failure = error; child.kill('SIGKILL'); }
        });
        child.on('close', code => {
            clearTimeout(timer);
            if (failure) reject(failure);
            else if (!checked || code !== 0 || /Failed to load extension|Error loading extension/i.test(stderr)) {
                reject(new Error(`RPC smoke failed (${code}): ${stderr}`));
            } else resolve();
        });
        child.stdin.write(`${JSON.stringify({ id: 'commands', type: 'get_commands' })}\n`);
    });
    console.log('Smoke passed: embedded Node, Pi CLI and OptChat RPC registration; no model calls.');
} finally { rmSync(temporary, { recursive: true, force: true }); }
