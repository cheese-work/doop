import { execFileSync } from 'node:child_process'

/** Use the image stamp when present, otherwise read the checkout once at startup. */
export function resolveBuildStamp(revision: string, commitTime: string) {
  if (revision && commitTime) return { revision, commitTime }
  try {
    const [gitRevision = '', gitTime = ''] = execFileSync('git', ['show', '-s', '--format=%H %cI', 'HEAD'], {
      timeout: 1500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(/\s+/)
    return { revision: revision || gitRevision, commitTime: commitTime || gitTime }
  } catch {
    return { revision, commitTime }
  }
}
