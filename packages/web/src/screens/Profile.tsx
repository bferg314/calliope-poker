import { useEffect, useRef, useState, type RefObject } from 'react';
import { STATS_PAGE, type RoomMode } from '@calliope/shared';
import { api, ApiError } from '../api.js';
import { DeckPicker } from '../components/DeckPicker.js';
import { useConfirm } from '../components/Modal.js';
import { ResumeBanner } from '../components/ResumeBanner.js';
import { ThemePicker } from '../components/ThemePicker.js';
import { KeysPicker } from '../components/KeysPicker.js';
import { TemplateList } from '../components/TemplateList.js';
import { TopBar } from '../components/TopBar.js';
import { fmt, fmtDate, fmtSigned } from '../format.js';
import { useRouter } from '../router.js';
import { useSession } from '../session.js';

interface Stats {
  nights: { code: string; name: string; endedAt: string; net: number; finalStack: number; totalIn: number; handsPlayed: number }[];
  totals: { nights: number; net: number; handsPlayed: number; handsWon: number; showdownsSeen: number; showdownsWon: number; vpipHands: number; biggestPotWon: number };
  page: { limit: number; offset: number; total: number };
}

/** The three kinds of table count apart, so a night against bots never mixes with one among friends. */
const STATS_MODES: { mode: RoomMode; label: string; none: string }[] = [
  { mode: 'friends', label: 'With friends', none: 'No finished sessions yet.' },
  { mode: 'solo', label: 'Solo', none: 'No finished solo sessions yet.' },
  { mode: 'trainer', label: 'Trainer', none: 'No finished trainer sessions yet.' },
];

export function Profile(): JSX.Element {
  const { user, rename, setPhrase, logout } = useSession();
  const confirm = useConfirm();
  const { navigate } = useRouter();
  const [name, setName] = useState(user?.name ?? '');
  const [stats, setStats] = useState<Stats | null>(null);
  const [statsMode, setStatsMode] = useState<RoomMode>('friends');
  const [page, setPage] = useState(0);
  const newer = useRef<HTMLButtonElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  const refocus = useRef<RefObject<HTMLButtonElement> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A new kind of table starts again from nothing; a new page keeps the old rows
  // on screen until the next arrive, so the pager stays put under a finger or a pad.
  useEffect(() => { setStats(null); }, [statsMode]);
  useEffect(() => {
    let live = true;
    api<Stats>('GET', `/api/stats/me?mode=${statsMode}&limit=${STATS_PAGE}&offset=${page * STATS_PAGE}`)
      .then((s) => {
        if (!live) return;
        // Fewer nights than the page assumed (a fresh device, another tab): go to the last real page.
        const last = Math.max(0, Math.ceil(s.page.total / STATS_PAGE) - 1);
        if (page > last) { setPage(last); return; }
        setStats(s);
      })
      .catch(() => { if (live) setStats(null); });
    return () => { live = false; };
  }, [statsMode, page]);
  useEffect(() => {
    refocus.current?.current?.focus();
    refocus.current = null;
  }, [page]);

  if (!user) return <div className="page" />;

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const t = stats?.totals;
  return (
    <div className="page page-narrow" style={{ maxWidth: 720 }}>
      <TopBar />
      <ResumeBanner />
      <div className="stack" style={{ paddingTop: 'var(--s-4)' }}>
        <div className="label">your profile</div>
        <h1>{user.name}</h1>
        {!user.recovered && (
          <p className="muted">
            Your stats move with you to other devices once you’ve used your ticket at least once. Until then they live on this device.
          </p>
        )}

        <div className="settings-section">
          <h3>Name</h3>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input className="input" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} />
            <button className="btn" disabled={busy || !name.trim() || name.trim() === user.name} onClick={() => void run(() => rename(name.trim()))}>Rename</button>
          </div>
          <p className="micro">Your ticket words stay the same. Recover with the new name next time.</p>
        </div>

        <div className="settings-section">
          <h3>Ticket</h3>
          <p className="muted" style={{ margin: 0 }}>Five words that bring this record back on another device. New words are shown once, and you can choose your own from there.</p>
          <div className="row">
            <button
              className="btn"
              disabled={busy}
              onClick={() => void run(async () => {
                const ok = await confirm({
                  title: 'New ticket words?',
                  body: <p>Your old five words stop working the moment these are made. Write the new ones down before you close the page.</p>,
                  confirmLabel: 'Make new words',
                  tone: 'danger',
                });
                if (ok) await setPhrase(null);
              })}
            >
              New ticket words
            </button>
          </div>
        </div>

        <div className="settings-section">
          <h3>Table templates</h3>
          <TemplateList />
        </div>

        <div className="settings-section">
          <h3>Look</h3>
          <ThemePicker />
          <h4 className="label deck-heading">deck</h4>
          <DeckPicker />
        </div>

        <div className="settings-section">
          <h3>Keys</h3>
          <KeysPicker />
          <h4 className="label deck-heading">controller</h4>
          <dl className="pad-map">
            <dt>D-pad or left stick</dt><dd>move between controls</dd>
            <dt>A</dt><dd>press; on a number or a list, pick it up to change it, then A again when done</dd>
            <dt>B</dt><dd>back: put a value down, close a dialog, the bet slip or the menu</dd>
            <dt>X / Y</dt><dd>fold / bet or raise, at your turn or ahead of it</dd>
            <dt>LB / RB</dt><dd>a number, ten steps down or up</dd>
            <dt>Start</dt><dd>the table menu</dd>
            <dt>Right stick</dt><dd>scroll</dd>
          </dl>
          <p className="micro">Any controller the browser knows. When your turn comes, you are put on check or call.</p>
        </div>

        <div className="settings-section">
          <h3>Lifetime</h3>
          <div className="row stats-modes" role="tablist" aria-label="Which tables">
            {STATS_MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                role="tab"
                aria-selected={m.mode === statsMode}
                className={`btn btn-small ${m.mode === statsMode ? 'btn-ink' : 'btn-quiet'}`}
                onClick={() => { setStatsMode(m.mode); setPage(0); }}
              >
                {m.label}
              </button>
            ))}
          </div>
          {t && t.nights > 0 && stats ? (
            <>
              <div className="report-cards">
                <div className="report-card"><div className="label">sessions</div><div className="big num">{t.nights}</div></div>
                <div className="report-card"><div className="label">net chips</div><div className={`big num ${t.net > 0 ? 'pos' : t.net < 0 ? 'neg' : ''}`}>{fmtSigned(t.net)}</div></div>
                <div className="report-card"><div className="label">hands</div><div className="big num">{fmt(t.handsPlayed)}</div><div className="micro">{t.handsWon} won · played {t.handsPlayed ? Math.round((t.vpipHands / t.handsPlayed) * 100) : 0}%</div></div>
                <div className="report-card"><div className="label">showdowns</div><div className="big num">{t.showdownsWon}/{t.showdownsSeen}</div><div className="micro">biggest pot {fmt(t.biggestPotWon)}</div></div>
              </div>
              <table className="ledger">
                <thead>
                  <tr><th>date</th><th>table</th><th className="num">hands</th><th className="num">net</th></tr>
                </thead>
                <tbody>
                  {stats.nights.map((n) => (
                    <tr key={n.code}>
                      <td>{fmtDate(new Date(n.endedAt).getTime())}</td>
                      <td><a href={`/r/${n.code}`} onClick={(e) => { e.preventDefault(); navigate(`/r/${n.code}`); }}>{n.name}</a></td>
                      <td className="num">{n.handsPlayed}</td>
                      <td className={`num ${n.net > 0 ? 'pos' : n.net < 0 ? 'neg' : ''}`}>{fmtSigned(n.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pager
                stats={stats}
                page={page}
                newer={newer}
                older={older}
                onPage={(next) => {
                  setPage(next);
                  // The button pressed goes grey at either end: hand focus to the
                  // other one, which still turns the page.
                  const pages = Math.ceil(stats.page.total / STATS_PAGE);
                  const atEnd = next === 0 ? newer : next === pages - 1 ? older : null;
                  if (atEnd && document.activeElement === atEnd.current) refocus.current = atEnd === newer ? older : newer;
                }}
              />
            </>
          ) : stats ? (
            <p className="muted">{STATS_MODES.find((m) => m.mode === statsMode)!.none}</p>
          ) : null}
        </div>

        {error && <div className="error">{error}</div>}
        <div className="settings-section">
          <button
            className="btn btn-quiet"
            onClick={() => void run(async () => {
              const ok = await confirm({
                title: 'Forget you on this device?',
                body: <p>Your record stays, but the only way back to it is your name and the five ticket words. Nobody can recover them for you.</p>,
                confirmLabel: 'Forget me',
                tone: 'danger',
              });
              if (ok) { await logout(); navigate('/'); }
            })}
          >
            Forget me on this device
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Previous and next under the night history, and where in it you are; nothing
 * while it fits one page. The end that goes nowhere is greyed with aria-disabled
 * rather than disabled, so it stays in reach of the keyboard and the D-pad: on
 * the first page, Newer is the way down from the tabs to Older beside it.
 */
function Pager({ stats, page, newer, older, onPage }: {
  stats: Stats;
  page: number;
  newer: RefObject<HTMLButtonElement>;
  older: RefObject<HTMLButtonElement>;
  onPage: (page: number) => void;
}): JSX.Element | null {
  const { total } = stats.page;
  const pages = Math.ceil(total / STATS_PAGE);
  if (pages <= 1) return null;
  const first = page * STATS_PAGE + 1;
  const last = Math.min(total, first + STATS_PAGE - 1);
  return (
    <nav className="pager" aria-label="Past sessions">
      <button ref={newer} type="button" className="btn btn-small btn-quiet" aria-disabled={page === 0} onClick={() => { if (page > 0) onPage(page - 1); }}>
        Newer
      </button>
      <span className="micro num" aria-live="polite">{fmt(first)} to {fmt(last)} of {fmt(total)}</span>
      <button ref={older} type="button" className="btn btn-small btn-quiet" aria-disabled={page >= pages - 1} onClick={() => { if (page < pages - 1) onPage(page + 1); }}>
        Older
      </button>
    </nav>
  );
}
