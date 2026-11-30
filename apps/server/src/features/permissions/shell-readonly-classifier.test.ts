import { describe, expect, it } from "vitest";
import { isStrictReadOnlyShellCommand } from "./shell-readonly-classifier.js";

describe("严格只读 Shell 命令语义分类器", () => {
  it("放行常见纯查看与搜索命令（含 2>/dev/null、管道与逻辑连接）", () => {
    const allowed = [
      "ls apps/server/src/agent apps/server/src/agent/engine apps/server/src/features 2>/dev/null",
      "ls -la 2> /dev/null",
      "ls -la 2>&1",
      "pwd",
      "cat package.json",
      "head -n 20 README.md",
      "tail -n 30 apps/server/src/app.ts",
      "wc -l apps/server/src/app.ts",
      "stat package.json",
      "file package.json",
      "file -b package.json",
      "file --mime-type package.json",
      "tree -L 2 apps/server",
      "realpath .",
      "dirname apps/server/src/app.ts",
      "basename apps/server/src/app.ts",
      "which node",
      "echo hello",
      "printf '%s\\n' ok",
      "uname -a",
      "date",
      "true",
      "false",
      "id",
      "whoami",
      "rg -n 'foo|bar' apps/server/src | head -n 20",
      "grep -rn 'permission' apps/server/src/features/permissions",
      "egrep -n 'foo|bar' package.json",
      "fgrep 'vitest' package.json",
      "diff -u a.txt b.txt",
      "cmp a.txt b.txt",
      "sort package.json | uniq -c",
      "sort -k2 -n file.txt",
      "cut -d: -f1 /etc/hosts | tr 'a-z' 'A-Z' | nl",
      "find apps/server/src -name '*.ts' -type f",
      'find apps/server/src -name "*.ts" -type f',
      "find . -maxdepth 2 -name '*.test.ts'",
      "sed -n '1,50p' package.json",
      "sed -n '/vitest/p' package.json",
      "pwd && ls -la",
      "ls missing 2>/dev/null || echo fallback",
      "pwd; whoami",
    ];
    for (const command of allowed) {
      expect(isStrictReadOnlyShellCommand(command), command).toBe(true);
    }
  });

  it("放行 git 只读子命令与查询参数", () => {
    const allowed = [
      "git status",
      "git -C apps/server status --short",
      "git --no-pager log -n 10 --oneline",
      "git diff HEAD~1 -- apps/web/src",
      "git show HEAD:package.json",
      "git rev-parse --show-toplevel",
      "git ls-files apps/server",
      "git blame apps/server/src/app.ts",
      "git describe --tags --always",
      "git shortlog -sn",
      "git ls-tree HEAD",
      "git cat-file -p HEAD",
      "git merge-base main HEAD",
      "git rev-list --count HEAD",
      "git branch",
      "git branch -a",
      "git branch --show-current",
      "git branch --list 'feat*'",
      "git tag",
      "git tag -l",
      "git tag --list 'v*'",
      "git remote",
      "git remote -v",
      "git remote --verbose",
      "git remote get-url origin",
    ];
    for (const command of allowed) {
      expect(isStrictReadOnlyShellCommand(command), command).toBe(true);
    }
  });

  it("拒绝空字符串、未闭合引号、多行注入、命令替换、进程替换与后台符", () => {
    const rejected = [
      "",
      "   \t  ",
      "ls 'unclosed",
      'ls "unclosed',
      "ls \\",
      "ls\nrm -rf /",
      "ls\r\nwhoami",
      "ls\0whoami",
      "echo `whoami`",
      'echo "$(whoami)"',
      "ls $(pwd)",
      `echo \${HOME}`,
      "cat <(ls)",
      "cat >(cat)",
      "ls &",
      "ls |& head",
      "(ls)",
      "; ls",
      "ls |",
      "ls &&",
      "ls && ; pwd",
      "ls # comment",
      "PATH=/tmp ls",
    ];
    for (const command of rejected) {
      expect(isStrictReadOnlyShellCommand(command), command).toBe(false);
    }
  });

  it("拒绝写文件重定向与输入重定向，仅放行 2>/dev/null", () => {
    const rejected = [
      "ls > out.txt",
      "ls >> out.txt",
      "ls >| out.txt",
      "ls &> out.txt",
      "ls 1> out.txt",
      "ls 1>/dev/null",
      "ls > /dev/null",
      "ls <> file.txt",
      "ls 2> err.txt",
      "ls 2>/dev/null.bak",
      'ls "2">/dev/null',
      "ls 2 > /dev/null",
      "cat < secret.txt",
      "cat <<< 'hello'",
    ];
    for (const command of rejected) {
      expect(isStrictReadOnlyShellCommand(command), command).toBe(false);
    }
  });

  it("拒绝写命令、脚本解释器、包管理器与任意危险标志", () => {
    const rejected = [
      "rm -rf /tmp/x",
      "mv a b",
      "cp a b",
      "chmod 777 a",
      "chown root a",
      "mkdir dir",
      "touch a",
      "tee out.txt",
      "curl https://example.com",
      "wget https://example.com",
      "node -e 'console.log(1)'",
      "python3 -c 'print(1)'",
      "npm test",
      "pnpm build",
      "sh -c 'ls'",
      "bash -c 'ls'",
      "eval 'ls'",
      "find . -name '*.ts' | xargs rm",
      "find . -exec rm {} +",
      "find . -execdir cat {} +",
      "find . -ok rm {} +",
      "find . -delete",
      "find . -fprint out.txt",
      "find . -fls out.txt",
      "find . -name *.ts",
      "find . -name *.ts -type f",
      "find . -name [ab].ts",
      "find . -path src/*/package.json",
      "file -C a.png",
      "file -bC a.png",
      "file -Cb a.png",
      "file --compile a.png",
      "sort -o out.txt file.txt",
      "sort --o out.txt file.txt",
      "sort --out out.txt file.txt",
      "sort --outp out.txt file.txt",
      "sort --out=out.txt file.txt",
      "sort --output=out.txt file.txt",
      "sort --compress-program=sh file.txt",
      "uniq in.txt out.txt",
      "tree -o out.txt",
      "rg --pre evil foo",
      "printf -v OUT '%s' hi",
      "date -s '2026-01-01'",
      "sed -i 's/a/b/g' file.txt",
      "sed --in-place 's/a/b/g' file.txt",
      "sed -n '1,5w out.txt' file.txt",
      "sed -n '1e id' file.txt",
      "sed 's/a/b/g' file.txt",
      "git -c core.fsmonitor=evil status",
      "git branch new-feature",
      "git branch -d old-feature",
      "git branch -D old-feature",
      "git branch -m a b",
      "git branch -M a b",
      "git branch -c a b",
      "git branch --delete old",
      "git tag v1.0.0",
      "git tag -d v1.0.0",
      "git tag -a v1.0.0 -m msg",
      "git remote add origin https://example.com/a.git",
      "git remote set-url origin https://example.com/a.git",
      "git remote remove origin",
      "git remote show origin",
      "git remote get-url",
      "git diff --output=diff.patch",
      "git checkout -- .",
      "git reset --hard",
      "git commit -m 'msg'",
      "ls && rm -rf /tmp/x",
      "pwd | tee out.txt",
    ];
    for (const command of rejected) {
      expect(isStrictReadOnlyShellCommand(command), command).toBe(false);
    }
  });

  it("Windows 下拒绝单引号里的 cmd.exe 命令控制符，macOS/Linux 保持原行为", () => {
    const commands = [
      "grep 'a|b' package.json",
      "grep 'a&b' package.json",
      "cat 'a<b'",
      "cat 'a>b'",
    ];
    for (const command of commands) {
      expect(isStrictReadOnlyShellCommand(command, "win32"), command).toBe(
        false,
      );
      expect(isStrictReadOnlyShellCommand(command, "darwin"), command).toBe(
        true,
      );
      expect(isStrictReadOnlyShellCommand(command, "linux"), command).toBe(
        true,
      );
    }
  });
});
