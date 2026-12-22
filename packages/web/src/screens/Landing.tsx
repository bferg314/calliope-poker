import { useEffect, useId, useState } from 'react';
import {
  DEALERS_CHOICE, fromTemplateSettings, PRACTICE_LENGTHS, practiceLengthLabel, ROTATIONS,
  type PracticeChoice, type PracticeLength, type PracticeMode, type VariantInfo,
} from '@calliope/shared';
import { api, ApiError } from '../api.js';
import { ResumeBanner } from '../components/ResumeBanner.js';
import { TopBar } from '../components/TopBar.js';
import { useRouter } from '../router.js';
import { useSession } from '../session.js';
import { lastTemplateId, setLastTemplateId, templateSummary, useTemplates } from '../templates.js';
import {
  DEFAULT_SOLO, practiceLengthWords, sameLength, savedSolo, savedTrainerLength, saveSolo, saveTrainerLength, shortDescription, soloGameName,
  type SoloSetup,
} from '../practice.js';

/**
 * Playing by yourself: each way in has a title and a line about what it
 * deals, which is the last setup that started a table on this device. Solo
 * deals any game; the trainer deals hold'em, the one game its coach knows.
 */
const soloLine = (s: SoloSetup): string => {
  const words = practiceLengthWords(s.length);
  return `${s.name} against five bots${words ? `, ${words}` : ''}.`;
};
const trainerLine = (length: PracticeLength): string => {
  const words = practiceLengthWords(length);
  return `Hold'em${words ? ` for ${words}` : ''}, with notes on every decision.`;
};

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
  const [solo, setSolo] = useState<SoloSetup>(savedSolo);
  const [trainerLength, setTrainerLength] = useState<PracticeLength>(savedTrainerLength);
  /** The picker under the practice buttons: every game for solo, or the trainer's length alone. */
  const [picker, setPicker] = useState<PracticeMode | null>(null);
  const [pickLength, setPickLength] = useState<PracticeLength>(solo.length);
  const [variantsFailed, setVariantsFailed] = useState(false);
  const [variantsTry, setVariantsTry] = useState(0);
  const ids = useId();

  // The games on offer are read for a template or for the solo picker, and only then.
  const hasTemplates = !!templates.list?.length;
  const wantVariants = hasTemplates || picker === 'solo';
  useEffect(() => {
    if (!wantVariants || variants) return;
    let live = true;
    setVariantsFailed(false);
    api<VariantInfo[]>('GET', '/api/variants').then(
      (v) => { if (live) setVariants(v); },
      () => { if (live) setVariantsFailed(true); },
    );
    return () => { live = false; };
  }, [wantVariants, variants, variantsTry]);

  // Escape folds the picker away, as its link does.
  useEffect(() => {
    if (!picker) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setPicker(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picker]);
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

  /**
   * One click into a table against the bots: the server seats everyone and
   * deals. What started a table becomes what the button deals next time.
   */
  const practice = async (mode: PracticeMode, choice: PracticeChoice, name: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ code: string }>('POST', '/api/rooms', { mode, practice: choice });
      if (mode === 'solo') saveSolo({ ...choice, name });
      else saveTrainerLength(choice.length);
      navigate(`/r/${r.code}`);
    } catch (e) {
      // A saved setup this server no longer deals goes back to hold'em with no set length.
      if (e instanceof ApiError && (e.code === 'bad-practice' || e.code === 'invalid')) {
        if (mode === 'solo') { saveSolo(null); setSolo(DEFAULT_SOLO); setPickLength(DEFAULT_SOLO.length); }
        else { saveTrainerLength(null); setTrainerLength(DEFAULT_SOLO.length); }
        setError('That game is not dealt here any more. Pick another, or deal hold\'em.');
      } else {
        setError(e instanceof ApiError ? e.message : 'Could not start a practice table');
      }
    } finally {
      setBusy(false);
    }
  };

  const playAlone: { mode: PracticeMode; title: string; line: string; deal: () => void; more: string }[] = [
    { mode: 'solo', title: 'Solo', line: soloLine(solo), deal: () => void practice('solo', solo, solo.name), more: 'Custom Solo' },
    { mode: 'trainer', title: 'Trainer', line: trainerLine(trainerLength), deal: () => void practice('trainer', { game: 'holdem', length: trainerLength }, "Hold'em"), more: 'Custom Trainer' },
  ];

  const lengthButtons = (selected: PracticeLength, onPick: (l: PracticeLength) => void, label: string): JSX.Element => (
    <div className="picker-lengths" role="radiogroup" aria-label={label}>
      {PRACTICE_LENGTHS.map((l) => {
        const on = sameLength(l, selected);
        return (
          <button
            key={practiceLengthLabel(l)}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={busy}
            className={`btn btn-small ${on ? 'btn-ink' : ''}`}
            onClick={() => onPick(l)}
          >
            {practiceLengthLabel(l)}
          </button>
        );
      })}
    </div>
  );

  const tiles: { id: string; name: string; line: string }[] = variants
    ? [
      ...variants.map((v) => ({ id: v.id, name: soloGameName(v.id, variants), line: shortDescription(v.description) })),
      { id: DEALERS_CHOICE, name: "Dealer's choice", line: 'Every game, picked by whoever deals.' },
      ...ROTATIONS.map((r) => ({ id: r.id, name: r.name, line: r.description })),
    ]
    : [];

  const pickerPanel = picker === 'solo' ? (
    <div className="panel stack practice-picker" id={`${ids}-picker`}>
      <div className="stack picker-part">
        <span className="label" id={`${ids}-length`}>length</span>
        {lengthButtons(pickLength, setPickLength, 'Length')}
      </div>
      <div className="stack picker-part">
        <span className="label">game</span>
        {variants ? (
          <div className="game-tiles">
            {tiles.map((t) => (
              <button
                key={t.id}
                type="button"
                className="btn game-tile"
                disabled={busy}
                data-game={t.id}
                aria-describedby={`${ids}-tile-${t.id}`}
                onClick={() => void practice('solo', { game: t.id, length: pickLength }, t.name)}
              >
                <span className="game-tile-name">{t.name}</span>
                <span className="game-tile-line" id={`${ids}-tile-${t.id}`}>
                  {t.id === solo.game && <span className="label game-tile-last">last played · </span>}
                  {t.line}
                </span>
              </button>
            ))}
          </div>
        ) : variantsFailed ? (
          <div className="row">
            <span className="micro">Could not load the games.</span>
            <button type="button" className="btn btn-small" onClick={() => setVariantsTry((n) => n + 1)}>Try again</button>
          </div>
        ) : (
          <span className="micro">Reading the games.</span>
        )}
      </div>
      <p className="micro" style={{ margin: 0 }}>Tap a game to deal it. Solo deals that game and length next time.</p>
    </div>
  ) : picker === 'trainer' ? (
    <div className="panel stack practice-picker" id={`${ids}-picker`}>
      <span className="label">trainer length</span>
      {lengthButtons(trainerLength, (l) => void practice('trainer', { game: 'holdem', length: l }, "Hold'em"), 'Trainer length')}
      <p className="micro" style={{ margin: 0 }}>Tap a length to deal hold&apos;em with the coach. The trainer keeps it for next time.</p>
    </div>
  ) : null;

  const practiceBlock = (
    <div className="stack play-alone">
      <div className="ornament">
        <span className="micro">Or play by yourself</span>
      </div>
      <div className="play-alone-buttons">
        {playAlone.map((p) => (
          <button
            key={p.mode}
            type="button"
            className="btn play-alone-btn"
            disabled={busy}
            aria-labelledby={`${ids}-${p.mode}-title`}
            aria-describedby={`${ids}-${p.mode}-line`}
            onClick={p.deal}
          >
            <span className="play-alone-title" id={`${ids}-${p.mode}-title`}>{p.title}</span>
            <span className="play-alone-line" id={`${ids}-${p.mode}-line`}>{p.line}</span>
          </button>
        ))}
        {playAlone.map((p) => (
          <button
            key={`${p.mode}-more`}
            type="button"
            className="btn btn-quiet btn-small play-alone-more"
            aria-expanded={picker === p.mode}
            aria-controls={picker === p.mode ? `${ids}-picker` : undefined}
            onClick={() => {
              if (picker === p.mode) { setPicker(null); return; }
              if (p.mode === 'solo') setPickLength(solo.length);
              setPicker(p.mode);
            }}
          >
            {p.more}
          </button>
        ))}
      </div>
      {pickerPanel}
      {error && !claiming && !creating && <div className="error">{error}</div>}
    </div>
  );

  const join = (): void => {
    const c = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length < 4) return;
    navigate(`/r/${c}`);
  };

  return (
    <div className="page page-mid">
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
        Sixteen games, from Hold'em to Badugi, dealer's choice, HORSE and 8-game.
      </p>
    </div>
  );
}
