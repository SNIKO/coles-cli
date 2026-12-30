import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import manifest from '../package.json' with { type: 'json' }

const npm = process.env.npm_execpath
assert.ok(npm, 'Run this check via npm.')
const directory = await mkdtemp(join(tmpdir(), 'coles-package-'))
try {
  const tarball = process.argv[2] ? resolve(process.argv[2]) : pack(directory)
  const isWindows = process.platform === 'win32'
  const bin = isWindows ? directory : join(directory, 'bin')
  const runtime = join(directory, 'runtime')
  await mkdir(runtime)
  if (isWindows) {
    await copyFile(process.execPath, join(runtime, 'node.exe'))
  } else {
    await symlink(process.execPath, join(runtime, 'node'))
  }
  const env = {
    ...process.env,
    PATH: [bin, runtime].join(delimiter),
  }
  if (!isWindows) env.npm_config_script_shell = '/bin/sh'
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      private: true,
      scripts: { help: 'coles --help', version: 'coles --version' },
    }),
  )
  runNpm(
    [
      'install',
      '--global',
      '--prefix',
      directory,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      tarball,
    ],
    {
      cwd: directory,
      env,
    },
  )
  const help = runNpm(['run', '--silent', 'help'], { cwd: directory, env })
  assert.match(help, /Usage: coles/)
  assert.match(help, /\bsearch\b/)
  assert.match(help, /\bdetails\b/)
  assert.equal(
    runNpm(['run', '--silent', 'version'], { cwd: directory, env }).trim(),
    manifest.version,
  )
  console.log(`Verified coles ${manifest.version} from the npm tarball.`)
} finally {
  await rm(directory, { recursive: true, force: true })
}

function pack(destination) {
  const output = runNpm(
    ['pack', '--json', '--pack-destination', destination],
    {},
  )
  const [packed] = JSON.parse(output)
  const files = packed.files.map((file) => file.path)
  assert.ok(files.includes('dist/cli.js'))
  const allowed = new Set([
    'README.md',
    'LICENSE',
    'package.json',
    'CHANGELOG.md',
  ])
  for (const file of files) {
    assert.ok(
      file.startsWith('dist/') || allowed.has(file),
      `Unexpected package file: ${file}`,
    )
  }
  return join(destination, packed.filename)
}

function runNpm(args, options) {
  return execFileSync(process.execPath, [npm, ...args], {
    ...options,
    encoding: 'utf8',
    timeout: 90_000,
  })
}
