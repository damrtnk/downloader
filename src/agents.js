// The line that adds this app to each agent, with the app's real command filled
// in. Shown by the Settings card "Use from an agent"; the README has the same
// lines with example paths. Checked against each agent's docs on 2026-12-07
// (NOTES.md, task 2.23). No Electron here, so it is tested without the app.

// A command as a POSIX shell or PowerShell reads it.
export function quote(cmd, platform = process.platform) {
  if (platform === 'win32') return /[\s'"&()]/.test(cmd) ? `"${cmd}"` : cmd;
  return /^[\w@%+=:,./-]+$/.test(cmd) ? cmd : `'${cmd.replace(/'/g, `'\\''`)}'`;
}

// The JSON most MCP clients take (mcpServers).
export const mcpJson = (command) => `{
  "mcpServers": {
    "downloader": { "command": ${JSON.stringify(command)}, "args": ["--mcp"] }
  }
}`;

// command: how this copy of the app starts (a path, or "downloader" on PATH).
export function agentLines(command, platform = process.platform) {
  const q = quote(command, platform);
  const win = platform === 'win32';
  const home = (p) => (win ? `%USERPROFILE%\\${p.replace(/\//g, '\\')}` : `~/${p}`);
  const claudeDesktop =
    platform === 'darwin'
      ? '~/Library/Application Support/Claude/claude_desktop_config.json'
      : win
        ? '%APPDATA%\\Claude\\claude_desktop_config.json'
        : '~/.config/Claude/claude_desktop_config.json';
  return [
    { id: 'claude-code', name: 'Claude Code', how: 'Run in a terminal:', text: `claude mcp add --scope user downloader -- ${q} --mcp` },
    {
      id: 'codex',
      name: 'Codex, ChatGPT desktop app',
      how: `Run in a terminal. The ChatGPT desktop app reads the same file (${home('.codex/config.toml')}), or add it there in Settings, MCP servers.`,
      text: `codex mcp add downloader -- ${q} --mcp`,
    },
    { id: 'claude-desktop', name: 'Claude Desktop', how: `Add to ${claudeDesktop}, then restart Claude:`, text: mcpJson(command) },
    { id: 'cursor', name: 'Cursor', how: `Add to ${home('.cursor/mcp.json')}:`, text: mcpJson(command) },
    { id: 'gemini', name: 'Gemini CLI', how: 'Run in a terminal:', text: `gemini mcp add -s user downloader ${q} -- --mcp` },
    { id: 'opencode', name: 'OpenCode', how: 'Run in a terminal:', text: `opencode mcp add downloader --global -- ${q} --mcp` },
    { id: 'pi', name: 'Pi', how: 'Run in a terminal:', text: `pi mcp add downloader -- ${q} --mcp` },
    { id: 'hermes', name: 'Hermes', how: 'Run in a terminal:', text: `hermes mcp add downloader --command ${q} --args --mcp` },
    { id: 'other', name: 'Other MCP clients', how: 'Most take this JSON (stdio):', text: mcpJson(command) },
    {
      id: 'cli',
      name: 'Shell, no MCP',
      how: 'For agents that prefer a shell: one JSON line per run. help lists the options.',
      text: `${win ? '& ' : ''}${q} get <page-url> --json`,
    },
  ];
}
