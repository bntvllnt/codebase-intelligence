import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Whether file mode bits keep this process out: a folder set to `0o555` refuses
 * a new file and a file set to `0o000` refuses a read. They do for an ordinary
 * user, and they do not for root or any process that overrides file
 * permissions, so a test that forces a failure with `chmod` must expect the
 * write or the read to succeed there instead of being skipped.
 *
 * The answer comes from trying it, not from the user id, so a container that
 * grants the capability to a non-root user is handled too.
 *
 * @returns `true` when both a read-only folder and an unreadable file refuse access.
 * @example expect(report.targets[1].action).toBe(modeBitsApply() ? "failed" : "created")
 */
export function modeBitsApply(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-mode-probe-"));
  const locked = path.join(dir, "locked");
  const secret = path.join(dir, "secret");
  try {
    fs.mkdirSync(locked);
    fs.writeFileSync(secret, "x");
    fs.chmodSync(locked, 0o555);
    fs.chmodSync(secret, 0o000);
    const refuses = (attempt: () => void): boolean => {
      try {
        attempt();
        return false;
      } catch {
        return true;
      }
    };
    return refuses(() => fs.writeFileSync(path.join(locked, "probe"), "")) && refuses(() => fs.readFileSync(secret));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
