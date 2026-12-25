import { FormEvent, useState } from "react";
import { checkHealth, checkToken } from "../api/client";
import { addProfile, defaultApiBaseUrl, Profile, removeProfile } from "../api/session";
import { tr } from "../i18n";

export function AddWorkspaceForm({
  onAdded,
  existingCount = 0,
}: {
  onAdded: (profile: Profile) => void;
  existingCount?: number;
}) {
  const [name, setName] = useState(existingCount === 0 ? "Default" : "");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setChecking(true);
    try {
      // The installation's own server, as it is deployed (config.js) or built: never asked of the person.
      const trimmedUrl = defaultApiBaseUrl().replace(/\/$/, "");
      const healthy = await checkHealth(trimmedUrl);
      if (!healthy) {
        setError(tr("Could not reach the ARGUS server."));
        return;
      }
      const profile = addProfile(name.trim() || "Workspace", {
        baseUrl: trimmedUrl,
        token: token.trim(),
      });
      const valid = await checkToken();
      if (!valid) {
        setError(tr("Server reachable, but the token was rejected."));
        removeProfile(profile.id);
        return;
      }
      onAdded(profile);
    } finally {
      setChecking(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-slate-700">{tr("Workspace name")}</label>
        <input
          className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={tr("e.g. Production")}
          required
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-slate-700">{tr("API Token")}</label>
        <input
          type="password"
          className="mt-1 w-full rounded border border-slate-300 px-3 py-2 text-sm"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={tr("Paste your Bearer token")}
          required
        />
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={checking}
        className="w-full rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
      >
        {checking ? tr("Checking…") : existingCount === 0 ? tr("Sign in") : tr("Add workspace")}
      </button>
    </form>
  );
}
