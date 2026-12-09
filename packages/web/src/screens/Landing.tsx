import { useEffect, useId, useState } from 'react';
import { fromTemplateSettings, type PracticeMode, type VariantInfo } from '@calliope/shared';
import { api, ApiError } from '../api.js';
import { ResumeBanner } from '../components/ResumeBanner.js';
import { TopBar } from '../components/TopBar.js';
import { useRouter } from '../router.js';
import { useSession } from '../session.js';
import { lastTemplateId, setLastTemplateId, templateSummary, useTemplates } from '../templates.js';

/**
 * Playing by yourself: each way in has a title and a line about the game it
 * deals. Hold'em is the only game either deals today; when they deal others,
 * the line follows the game chosen, and the buttons stay the way in.
 */
const PLAY_ALONE: { mode: PracticeMode; title: string; line: (game: string) => string }[] = [
  { mode: 'solo', title: 'Solo', line: (game) => `${game} against five bots.` },
  { mode: 'trainer', title: 'Trainer', line: (game) => `${game}, with notes on every decision.` },
];
const PLAY_ALONE_GAME = "Hold'em";

const art = (file: string): string => `${import.meta.env.BASE_URL}art/${file}`;

/**
 * Bryan's plate of Calliope at cards with crows, in place of a title. Under
 * 560px, where the page is a phone's width, Calliope and one rook (3:2); from
 * 560px, where the page grows to 688px wide, Calliope and four crows (about
 * 1.95:1), whose detail is lost on a phone. Each keeps its own border and proportions.
 */
function LandingArt(): JSX.Element {
  return (
    <picture className="landing-art">
      <source
        media="(min-width: 560px)"
        srcSet={`${art('landing-crows-528.webp')} 528w, ${art('landing-crows-1056.webp')} 1056w`}
        // The page width, or a third of the height on a short screen (base.css).
        sizes="min(688px, calc(100vw - 32px), calc(34vh * 1056 / 541))"
        width={1056}
        height={541}
      />
      <img
        src={art('landing-rook-656.webp')}
        srcSet={`${art('landing-rook-328.webp')} 328w, ${art('landing-rook-656.webp')} 656w, ${art('landing-rook-1056.webp')} 1056w`}
        sizes="calc(100vw - 32px)"
        width={1056}
        height={704}
        alt="Calliope plays cards with crows in a moonlit birch wood."
        loading="eager"
        decoding="async"
        // Above the fold, so it comes first. React 18 knows no fetchPriority prop; the attribute passes through.
        {...{ fetchpriority: 'high' }}
      />
    </picture>
  );
}

/** "4 hours", "90 minutes", "1 hour 30 minutes". */
function fmtMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const hours = h === 1 ? '1 hour' : `${h} hours`;
  if (h === 0) return `${m} minutes`;
  return rest === 0 ? hours : `${hours} ${rest} minutes`;
}

export function Landing(): JSX.Element {
  const { navigate } = useRouter();
  const { user, restricted, limits, canOpenTables, claimHost, refreshInstance } = useSession();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [hostKey, setHostKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState<string | null>(null);
  const templates = useTemplates(creating);
  const [variants, setVariants] = useState<VariantInfo[] | null>(null);
  const [templateId, setTemplateId] = useState<string>(() => lastTemplateId() ?? '');
  const ids = useId();

  // A template needs the games on offer to be read, so fetch them only once there are templates.
  const hasTemplates = !!templates.list?.length;
  useEffect(() => {
    if (!hasTemplates || variants) return;
    api<VariantInfo[]>('GET', '/api/variants').then(setVariants, () => undefined);
  }, [hasTemplates, variants]);
  const template = variants ? templates.list?.find((t) => t.id === templateId) ?? null : null;
  const templateSettings = template && variants ? fromTemplateSettings(template.settings, variants.map((v) => v.id), Date.now()) : null;

  // How busy the server is changes while this page sits open.
  useEffect(() => refreshInstance(), [refreshInstance]);

  // The owner and admins are free of the limits, so they need not see them.
  const limited = limits && !user?.serverRole ? limits : null;
  const full = !!limited && limited.maxTables !== null && limited.inUse >= limited.maxTables;

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ code: string }>('POST', '/api/rooms', {
        name: name.trim() || undefined,
        password: password || undefined,
        // Resolved at the moment of dealing, so a clock end means tonight.
        settings: template && variants ? fromTemplateSettings(template.settings, variants.map((v) => v.id), Date.now()) : undefined,
      });
      setLastTemplateId(template?.id ?? null);
      navigate(`/r/${r.code}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create a table');
      refreshInstance();
    } finally {
      setBusy(false);
    }
  };

  const claim = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const role = await claimHost(hostKey.trim());
      setUnlocked(role === 'owner' ? 'You run this server.' : 'You help run this server.');
      refreshInstance();
      setClaiming(false);
      setHostKey('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not unlock');
    } finally {
      setBusy(false);
    }
  };

  /** One click into a table against the bots: the server seats everyone and deals. */
  const practice = async (mode: PracticeMode): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ code: string }>('POST', '/api/rooms', { mode });
      navigate(`/r/${r.code}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start a practice table');
    } finally {
      setBusy(false);
    }
  };

  const practiceBlock = (
    <div className="stack play-alone">
      <div className="ornament">
        <span className="micro">Or play by yourself</span>
      </div>
      <div className="play-alone-buttons">
        {PLAY_ALONE.map((p) => (
          <button
            key={p.mode}
            type="button"
            className="btn play-alone-btn"
            disabled={busy}
            aria-labelledby={`${ids}-${p.mode}-title`}
            aria-describedby={`${ids}-${p.mode}-line`}
            onClick={() => void practice(p.mode)}
          >
            <span className="play-alone-title" id={`${ids}-${p.mode}-title`}>{p.title}</span>
            <span className="play-alone-line" id={`${ids}-${p.mode}-line`}>{p.line(PLAY_ALONE_GAME)}</span>
          </button>
        ))}
      </div>
      {error && !claiming && !creating && <div className="error">{error}</div>}
    </div>
  );

  const join = (): void => {
    const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length < 4) return;
    navigate(`/r/${c}`);
  };

  return (
    <div className="page page-narrow" style={{ maxWidth: 720 }}>
      <TopBar />
      <ResumeBanner />
      {/* Top-aligned, a fixed step under the top bar on every size; flex: 1 keeps the folio at the foot. */}
      <div className="stack" style={{ flex: 1, justifyContent: 'flex-start', padding: 'var(--s-5) 0 var(--s-6)' }}>
        <h1 className="sr-only">Calliope Poker</h1>
        <LandingArt />
        {creating ? (
          <div className="stack">
            <h2>Open a table</h2>
            <div className="field">
              <span className="label">table name (optional)</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={`${user?.name ?? 'Someone'}'s table`} maxLength={24} />
            </div>
            <div className="field">
              <span className="label">password (optional)</span>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
            </div>
            {hasTemplates && variants && (
              <div className="field">
                <span className="label">settings</span>
                <select className="select" aria-label="Start from a template" value={template ? template.id : ''} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">Standard settings</option>
                  {templates.list!.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <span className="micro">
                  {templateSettings ? templateSummary(templateSettings, variants) : 'You can change any of it in the lobby.'}
                </span>
              </div>
            )}
            {limited?.maxTableMinutes && (
              <p className="micro" style={{ margin: 0 }}>
                Tables here close after {fmtMinutes(limited.maxTableMinutes)}. The hand being played always finishes.
              </p>
            )}
            {error && <div className="error">{error}</div>}
            <div className="row">
              <button className="btn btn-red" disabled={busy} onClick={() => void create()}>Open the table</button>
              <button className="btn btn-quiet" onClick={() => setCreating(false)}>back</button>
            </div>
          </div>
        ) : (
          <div className="stack">
            {claiming ? (
              <div className="panel stack">
                <div className="label">your key</div>
                <p className="micro" style={{ margin: 0 }}>
                  The <strong>HOST_KEY</strong> from the <code>.env</code> file on the machine running this server,
                  or an admin key its owner gave you.
                </p>
                <input
                  className="input"
                  type="password"
                  value={hostKey}
                  autoFocus
                  autoComplete="off"
                  onChange={(e) => setHostKey(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void claim(); }}
                  aria-label="Server key"
                />
                {error && <div className="error">{error}</div>}
                <div className="row">
                  <button className="btn btn-ink" disabled={busy || !hostKey} onClick={() => void claim()}>Unlock</button>
                  <button className="btn btn-quiet" onClick={() => { setClaiming(false); setError(null); }}>never mind</button>
                </div>
              </div>
            ) : canOpenTables ? (
              <>
                {unlocked && <p className="micro" style={{ margin: 0, textAlign: 'center' }}>{unlocked}</p>}
                <button className="btn btn-red" style={{ minHeight: 56 }} disabled={full} onClick={() => setCreating(true)}>
                  Open a table
                </button>
                {limited && limited.maxTables !== null && (
                  <p className="micro" style={{ margin: 0, textAlign: 'center' }}>
                    {full
                      ? `${limited.maxTables === 1 ? 'The one public table is' : `All ${limited.maxTables} public tables are`} in use. Try again in a little while, or join one with a code.`
                      : `${limited.inUse} of ${limited.maxTables} public ${limited.maxTables === 1 ? 'table' : 'tables'} in use.`}
                  </p>
                )}
              </>
            ) : (
              <div className="panel stack">
                <p style={{ margin: 0 }}>
                  Tables on this server are opened by the people who run it. Ask them for a room code or a link, and you can
                  sit down and play.
                </p>
                <button className="btn btn-quiet btn-small" style={{ alignSelf: 'flex-start' }} onClick={() => setClaiming(true)}>
                  I help run this server
                </button>
              </div>
            )}
            <div className="field">
              <span className="label" id={`${ids}-join`}>Got a code from someone?</span>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input
                  className="input code-input"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                  onKeyDown={(e) => { if (e.key === 'Enter') join(); }}
                  placeholder="K7Q2M4"
                  maxLength={6}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-label="Room code"
                  aria-describedby={`${ids}-join`}
                />
                <button className="btn btn-ink" onClick={join} disabled={code.length < 4}>Join</button>
              </div>
            </div>
            {practiceBlock}
          </div>
        )}
      </div>
      {restricted && canOpenTables && (
        <p className="micro" style={{ textAlign: 'center' }}>
          This server is set to host only. Other people can join your tables but cannot open their own.
        </p>
      )}
      {/* On a public server the key box is otherwise out of sight. */}
      {!claiming && !creating && canOpenTables && !user?.serverRole && limits && (
        <p className="micro" style={{ textAlign: 'center' }}>
          <button className="btn btn-quiet btn-small" onClick={() => setClaiming(true)}>I help run this server</button>
        </p>
      )}
      <p className="folio" style={{ textAlign: 'center' }}>
        Fourteen games, from Hold'em to Badugi, or dealer's choice.
      </p>
    </div>
  );
}
