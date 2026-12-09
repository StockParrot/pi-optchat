// Build and validate a source snapshot, then atomically select it as the active release.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2]);
const source = join(root, 'source');
const pi = join(source, 'pi');
const optchat = join(source, 'pi-optchat');
const offlineModelData = process.argv.includes('--offline-model-data');
const npm = join(root, 'runtime', `linux-${process.arch}`, 'lib/node_modules/npm/bin/npm-cli.js');
function run(command, args, cwd) {
    console.log(`\n==> ${command} ${args.join(' ')}`);
    return execFileSync(command, args, { cwd, stdio: 'inherit' });
}
function runNpm(args, cwd) { return run(process.execPath, [npm, ...args], cwd); }
function readJson(path) { return JSON.parse(readFileSync(path, 'utf8')); }
function writeJson(path, value) { writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`); }
function gitState(directory) {
    const git = args => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
    return { commit: git(['rev-parse', 'HEAD']), status: git(['status', '--porcelain']) };
}
for (const directory of [pi, optchat]) {
    if (!existsSync(join(directory, 'package.json'))) throw new Error(`Source missing: ${directory}`);
}
const origins = { pi: gitState(pi), optchat: gitState(optchat) };
// npm's newest AWS websocket tarball can be advertised before it is fetchable
// (3.972.68 returned 404). Reuse Pi's checked-in, installable resolution in the
// generated consumers only; never patch upstream manifests or lockfiles.
const registryOverrides = {
    '@aws-sdk/middleware-websocket': readJson(join(pi, 'package-lock.json')).packages['node_modules/@aws-sdk/middleware-websocket'].version,
};
// Install the monorepo exactly as locked. All internal packages resolve to workspaces.
runNpm(['ci', '--ignore-scripts'], pi);
// Fetch only ignored model data: unlike generate-models, this leaves tracked source
// wrappers untouched. The explicit offline flag reuses already hydrated data.
if (!offlineModelData) runNpm(['run', 'hydrate:model-data'], pi);

const id = `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${process.arch}-${process.pid}`;
const release = join(root, 'build', 'releases', id);
mkdirSync(release, { recursive: true });
try {
    // Use Pi's own coherent artifact workflow, including transitive local overrides.
    const { produceArtifactSet } = await import(pathToFileURL(join(pi, 'scripts/package-artifacts.mjs')));
    const { wireConsumer } = await import(pathToFileURL(join(pi, 'scripts/local-package-install.mjs')));
    const artifacts = produceArtifactSet({ repoRoot: pi, outDir: join(release, 'artifacts'), offlineModelData: true });
    const optBuild = join(release, 'optchat-build');
    // Copy uncommitted changes too, but never repository metadata or old dependencies.
    cpSync(optchat, optBuild, {
        recursive: true,
        filter: path => !['.git', 'node_modules', 'dist'].includes(path.slice(optchat.length + 1).split('/')[0]),
    });
    // Wire only the copy: upstream manifests and lockfiles remain merge-friendly.
    const optManifest = readJson(join(optBuild, 'package.json'));
    optManifest.overrides = { ...optManifest.overrides, ...registryOverrides };
    writeJson(join(optBuild, 'package.json'), optManifest);
    const localPeers = Object.keys(optManifest.peerDependencies ?? {}).filter(name => artifacts.packages.some(pkg => pkg.name === name));
    wireConsumer({ artifactSet: artifacts, consumerDirectory: optBuild, packageNames: localPeers });
    runNpm(['install', '--ignore-scripts'], optBuild);
    runNpm(['run', 'check'], optBuild);
    runNpm(['run', 'build'], optBuild);
    runNpm(['pack', '--ignore-scripts', '--pack-destination', join(release, 'artifacts')], optBuild);

    const app = join(release, 'app');
    mkdirSync(app);
    // Local tarballs, not registry versions of Pi/OptChat. npm only supplies third-party deps.
    writeJson(join(app, 'package.json'), {
        private: true, type: 'module', overrides: registryOverrides,
        dependencies: { 'pi-optchat': `file:../artifacts/${optManifest.name}-${optManifest.version}.tgz` },
    });
    wireConsumer({ artifactSet: artifacts, consumerDirectory: app, packageNames: ['@earendil-works/pi-coding-agent', ...localPeers] });
    runNpm(['install', '--omit=dev', '--ignore-scripts'], app);
    // Native accelerators are optional; mandatory runtime dependencies must be portable
    // JavaScript/Wasm. Refuse a release if a future upstream change violates that contract.
    const appLock = readJson(join(app, 'package-lock.json'));
    // Reviewed, version-pinned exceptions, matching Pi's install-lock policy:
    // GenAI's preinstall is an echo; protobufjs only warns about version ranges.
    // Neither generates runtime assets, and both scripts stay disabled.
    const scriptFreeRuntimeExceptions = new Set(['@google/genai@2.32.0', 'protobufjs@7.6.6']);
    for (const [path, pkg] of Object.entries(appLock.packages)) {
        const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
        const unreviewedScript = pkg.hasInstallScript && !scriptFreeRuntimeExceptions.has(`${name}@${pkg.version}`);
        if (pkg.os || pkg.cpu || unreviewedScript) {
            if (!pkg.optional) throw new Error(`Review new platform-specific runtime dependency: ${path}`);
        }
        if (artifacts.packages.some(pkg => pkg.name === name) && !pkg.resolved?.startsWith('file:')) {
            throw new Error(`Pi dependency escaped the local artifact set: ${path}`);
        }
    }
    // Run actual extension loading through the bundled CLI's RPC entry; no keys/model calls.
    const smoke = join(source, 'local-install', 'smoke.mjs');
    run(process.execPath, [smoke, app], source);
    writeJson(join(release, 'build-info.json'), {
        builtAt: new Date().toISOString(), builder: { node: process.version, platform: process.platform, arch: process.arch },
        sources: origins, piVersion: artifacts.getPackage('@earendil-works/pi-coding-agent').version,
        optchatVersion: optManifest.version, supportedRuntime: ['linux-x64', 'linux-arm64'],
    });
    // The tarballs and lockfiles stay beside the release, using relative file references.
    // Keep previous releases: open Pi processes may still be reading their lazy assets.
    rmSync(optBuild, { recursive: true });
    const next = join(root, 'build', '.current-next');
    rmSync(next, { force: true });
    symlinkSync(`releases/${id}`, next);
    renameSync(next, join(root, 'build', 'current'));
    console.log(`\nRelease activated: ${id}`);
} catch (error) {
    console.error(`\nBuild failed; current release was not changed. Inspection directory: ${release}`);
    throw error;
}
