 
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function rmDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

export function writeFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, "utf8");
}

export function writeJson(filePath, value) {
  writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

export function copyDir(src, dest) {
  ensureDir(dest);
  fs.cpSync(src, dest, { recursive: true });
}

export function exists(filePath) {
  return fs.existsSync(filePath);
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function safeFileName(value) {
  return String(value)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExecutable(filePath) {
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(command, { platform, env, cwd, fileCheck }) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const hasPath = pathApi.isAbsolute(command) ||
    (platform === "win32"
      ? /[\\/]/.test(command)
      : command.includes("/"));
  const pathValue =
    env.PATH ?? env.Path ?? env.path ?? "";
  const pathEntries = hasPath
    ? [""]
    : pathValue
        .split(platform === "win32" ? ";" : ":")
        .filter(Boolean);
  const extensions =
    platform !== "win32" || pathApi.extname(command)
      ? [""]
      : (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .filter(Boolean);

  for (const entry of pathEntries) {
    for (const extension of extensions) {
      const candidate = hasPath
        ? pathApi.resolve(cwd, command)
        : pathApi.join(entry, `${command}${extension}`);
      if (fileCheck(candidate)) return candidate;
    }
  }

  return null;
}

function commandNotFound(command) {
  return {
    available: false,
    executable: null,
    argsPrefix: [],
    shell: false,
    error: `Command is not available on PATH: ${command}`
  };
}

export function resolveCommand(command, options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    cwd = process.cwd(),
    fileCheck = isFile,
    executableCheck = isExecutable
  } = options;

  if (platform === "win32") {
    const shimName = command === "npm" ? "npm.cmd" : command;
    const shimPath = findOnPath(shimName, {
      platform,
      env,
      cwd,
      fileCheck
    });
    if (!shimPath) return commandNotFound(command);

    const configuredComspec = env.ComSpec ?? env.COMSPEC;
    const comspec = configuredComspec && fileCheck(configuredComspec)
      ? configuredComspec
      : "cmd.exe";

    const extension = path.win32.extname(shimName).toLowerCase();
    if (command === "npm" || extension === ".cmd" || extension === ".bat") {
      return {
        available: true,
        executable: comspec,
        argsPrefix: ["/d", "/s", "/c", shimName],
        shell: false
      };
    }

    return {
      available: true,
      executable: shimPath,
      argsPrefix: [],
      shell: false
    };
  }

  const executablePath = findOnPath(command, {
    platform,
    env,
    cwd,
    fileCheck: executableCheck
  });
  if (!executablePath) return commandNotFound(command);

  return {
    available: true,
    executable: command,
    argsPrefix: [],
    shell: false
  };
}

export function classifyCommandResult(result) {
  if (result.error?.code === "ENOENT") {
    return {
      status: "unavailable",
      exitCode: null,
      error: result.error.message
    };
  }

  if (result.error) {
    return {
      status: "failed",
      exitCode: Number.isInteger(result.status) ? result.status : null,
      error: result.error.message
    };
  }

  if (result.status === 0) {
    return {
      status: "succeeded",
      exitCode: 0,
      error: null
    };
  }

  return {
    status: "failed",
    exitCode: Number.isInteger(result.status) ? result.status : null,
    error: result.signal
      ? `Command terminated by signal ${result.signal}.`
      : `Command exited with status ${result.status}.`
  };
}

function outputText(value) {
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return typeof value === "string" ? value : "";
}

export function commandExists(command, options = {}) {
  return resolveCommand(command, options).available;
}

export function runCommand(command, args = [], options = {}) {
  const {
    cwd = process.cwd(),
    env = {},
    stdio = "inherit",
    platform = process.platform,
    spawn = spawnSync,
    fileCheck = isFile,
    executableCheck = isExecutable
  } = options;

  if (
    platform === "win32" &&
    command === "npm" &&
    (args.length !== 2 || args[0] !== "pack" || args[1] !== "--json")
  ) {
    return {
      status: "failed",
      exitCode: null,
      error: "Windows npm shim execution only permits the fixed 'pack --json' arguments.",
      stdout: "",
      stderr: ""
    };
  }

  const commandEnv = { ...process.env, ...env };
  const resolved = resolveCommand(command, {
    platform,
    env: commandEnv,
    cwd,
    fileCheck,
    executableCheck
  });

  if (!resolved.available) {
    return {
      status: "unavailable",
      exitCode: null,
      error: resolved.error,
      stdout: "",
      stderr: ""
    };
  }

  const result = spawn(resolved.executable, [...resolved.argsPrefix, ...args], {
    cwd,
    env: commandEnv,
    stdio,
    shell: false
  });
  const classified = classifyCommandResult(result);
  return {
    ...classified,
    stdout: outputText(result.stdout),
    stderr: outputText(result.stderr)
  };
}

export function rel(root, filePath) {
  return path.relative(root, filePath).replace(/\\/g, "/");
}
