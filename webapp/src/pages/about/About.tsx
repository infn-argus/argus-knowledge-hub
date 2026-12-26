import { useQuery } from "@tanstack/react-query";
import { metaApi } from "../../api/client";
import { Tr, locale, tr } from "../../i18n";

const EUPL_URL = "https://interoperable-europe.ec.europa.eu/collection/eupl/eupl-text-eupl-12";

interface ApiVersion {
  version: string;
  commit: string | null;
  built_at: string | null;
  api_version: string;
}

const WEB = {
  version: import.meta.env.VITE_APP_VERSION || "dev",
  commit: import.meta.env.VITE_APP_COMMIT || null,
  builtAt: import.meta.env.VITE_APP_BUILT_AT || null,
};

function release(version: string, commit: string | null, builtAt: string | null) {
  const parts = [version === "dev" ? tr("development build") : version];
  if (commit) parts.push(commit);
  if (builtAt) parts.push(`built ${new Date(builtAt).toLocaleString(locale())}`);
  return parts.join(" · ");
}

/** Who made the hub, under what licence, and which release is running. */
export function AboutPage() {
  const api = useQuery({ queryKey: ["api-version"], queryFn: () => metaApi.version(), staleTime: 60_000 });
  const mismatch = api.data && api.data.version !== WEB.version;
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{tr("ARGUS Knowledge Hub")}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {tr("Assets, tickets and documentation for the accelerators, in one place.")}
        </p>
      </div>
      <dl className="divide-y divide-slate-100 rounded border border-slate-200 bg-white text-sm">
        <Row label={tr("Author")}>Andrea Michelotti</Row>
        <Row label={tr("Email")}>
          <a className="text-blue-600 hover:underline" href="mailto:andrea.michelotti@infn.it">
            andrea.michelotti@infn.it
          </a>
        </Row>
        <Row label={tr("Web application")}>{release(WEB.version, WEB.commit, WEB.builtAt)}</Row>
        <Row label={tr("API")}>
          {api.data ? (
            <>
              {release(api.data.version, api.data.commit, api.data.built_at)}
              <span className="text-slate-500">{" · "}{tr("contract v{api_version}", { api_version: api.data.api_version })}</span>
            </>
          ) : api.isError ? <span className="text-red-600">{tr("not reachable")}</span> : "…"}
        </Row>
        <Row label={tr("Privacy")}>
          <a className="text-blue-600 hover:underline" href="/privacy.html" target="_blank" rel="noreferrer">
            {tr("How ARGUS and ARGUS Field use data")}
          </a>
        </Row>
        <Row label={tr("Mobile app")}>
          <Tr text="ARGUS Field, for Android and iOS: the APK is attached to each <a>release</a>; see <a2>Help → The mobile app</a2>." tags={{ a: (c) => <a className="text-blue-600 hover:underline" href="https://github.com/infn-argus/argus-knowledge-hub/releases/latest"
             target="_blank" rel="noreferrer">{c}</a>, a2: (c) => <a className="text-blue-600 hover:underline" href="/help/mobile-app">{c}</a> }} />
        </Row>
        <Row label={tr("Licence")}>
          <a className="text-blue-600 hover:underline" href={EUPL_URL} target="_blank" rel="noreferrer">
            {tr("European Union Public Licence v. 1.2 (EUPL-1.2)")}
          </a>
        </Row>
      </dl>
      {mismatch && (
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {tr("The web application ({version}) and the API ({version2}) are different releases: an update is probably still rolling out. Reload the page in a few minutes.", { version: WEB.version, version2: api.data?.version })}
        </p>
      )}
      <p className="text-xs text-slate-500">
        {tr("The web application, the ARGUS Field mobile application and the API are free software under the EUPL-1.2: you may use, copy, modify and redistribute them under its terms, which come with the source code.")}
      </p>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 px-4 py-3">
      <dt className="w-36 shrink-0 text-slate-500">{label}</dt>
      <dd className="text-slate-900">{children}</dd>
    </div>
  );
}
