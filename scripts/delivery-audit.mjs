export function audit(paths) {
  for (const path of paths.split('\0').filter(Boolean)) {
    if (/(^|\/)(node_modules|\.env[^/]*|daemon\.token|\.vscode\/settings\.json)(\/|$)|\.vsix$/i.test(path)
      || !/^(?:(?:src|shared|webview-ui|test|scripts|media|doc|graphs|\.github\/workflows)\/|(?:package(?:-lock)?\.json|README\.md|LICENSE|AGENTS\.md|\.gitignore|\.vscodeignore|\.vscode-test\.mjs|esbuild\.mjs|eslint\.config\.mjs|tsconfig\.json|vitest\.config\.ts|\.vscode\/(?:extensions|launch|tasks)\.json)$)/.test(path)) {
      throw new Error('Unexpected delivery path: ' + path);
    }
  }
}
