/**
 * Is there a newer Android build than the installed one?
 * The build workflow writes "build N" into the notes of release "android-latest",
 * and N is also the APK's versionCode (see .github/workflows/android.yml).
 */

const RELEASE_API = "https://api.github.com/repos/jiraiya78/AWASLPT/releases/tags/android-latest";

export function parseBuild(notes) {
  const m = /\bbuild (\d+)\b/i.exec(notes || "");
  return m ? Number(m[1]) : null;
}

/** @returns {Promise<number>} build number of the latest published APK */
export async function latestBuild() {
  const res = await fetch(RELEASE_API, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
    signal: AbortSignal.timeout?.(10000),
  });
  if (!res.ok) throw new Error(`Update check failed (${res.status})`);
  const build = parseBuild((await res.json()).body);
  if (build == null) throw new Error("Update check failed (no build number)");
  return build;
}
