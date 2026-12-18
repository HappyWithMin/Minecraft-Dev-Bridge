// Only public files go into a personal installation or a portable copy.
// The operator's .mcp.json and files under docs/验证 are local to the machine.
export const publicFiles = [
  'LICENSE', 'README.md', 'package.json', 'minecraft-versions.json',
  '.agents/plugins/marketplace.json', '.claude/settings.json',
  '.claude-plugin/marketplace.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json',
  'skills/minecraft-validation/SKILL.md', 'docs/独立安装.md', 'docs/共享实验室.md',
  'docs/自动化测试.md', 'docs/Windows与RTX.md', 'docs/存续管理.md'
];
