import { useEffect, useState } from "react";
import { api, type User } from "./api.ts";
import { Login } from "./Login.tsx";
import { DocList } from "./DocList.tsx";
import { EditorPage } from "./EditorPage.tsx";

/** Hash routes keep deep links working on any static host: #/ and #/doc/:id */
function useRoute(): string {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash.replace(/^#/, "") || "/";
}

export function navigate(path: string) {
  window.location.hash = path;
}

export function App() {
  const route = useRoute();
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api.me().then((r) => setUser(r.user)).catch(() => setUser(null));
  }, []);

  if (user === undefined) return <div className="center muted">Loading…</div>;
  if (user === null) return <Login onSignedIn={setUser} />;

  const signOut = async () => {
    await api.logout().catch(() => {});
    setUser(null);
    navigate("/");
  };

  const docMatch = route.match(/^\/doc\/([\w-]+)$/);
  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="logo" aria-hidden>▤</span> Ajaia Docs
        </a>
        <div className="spacer" />
        <span className="who" title={user.email}>
          <span className="avatar" aria-hidden>{user.name[0]}</span>
          <span className="who-name">{user.name}</span>
        </span>
        <button className="btn ghost" onClick={signOut}>Switch user</button>
      </header>
      {docMatch ? <EditorPage key={docMatch[1]} id={docMatch[1]} user={user} /> : <DocList user={user} />}
    </div>
  );
}
