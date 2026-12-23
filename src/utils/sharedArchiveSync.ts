import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import {
  HistoricalReportEntry,
  INITIAL_HISTORICAL_REPORTS,
  getReportNormalizedKey,
  mergeReportEntries,
} from './reportHistoryMemory';

const ARCHIVE_COLLECTION = 'app_shared_archive';
const DOC_2025 = 'reports_2025';
const DOC_2026 = 'reports_2026';
const DOC_2027 = 'reports_2027';

export interface SharedArchiveDoc {
  reports: HistoricalReportEntry[];
  updatedAt: number;
  updatedAtIso: string;
  updatedBy: string;
}

/**
 * Pulisce i dati rimuovendo eventuali campi undefined prima della scrittura su Firestore.
 */
function sanitizeForFirestore<T>(data: T): T {
  return JSON.parse(JSON.stringify(data));
}

function getEntryYearBucket(entry: HistoricalReportEntry): '2025' | '2026' | '2027' {
  const key = getReportNormalizedKey(entry);
  if (key.startsWith('2025')) return '2025';
  if (key.startsWith('2026')) return '2026';
  const yearMatch = key.match(/^(\d{4})-/);
  if (yearMatch && parseInt(yearMatch[1], 10) >= 2027) return '2027';
  return '2026';
}

/**
 * Salva l'intero archivio storico su Cloud Firestore suddiviso per anno (2025, 2026 e 2027+),
 * garantendo sincronizzazione istantanea e persistente su tutti i PC e smartphone Android.
 */
export async function pushSharedArchiveToCloud(
  allReports: HistoricalReportEntry[],
  userLabel: string
): Promise<void> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const reports2025 = allReports.filter((e) => getEntryYearBucket(e) === '2025');
  const reports2026 = allReports.filter((e) => getEntryYearBucket(e) === '2026');
  const reports2027 = allReports.filter((e) => getEntryYearBucket(e) === '2027');

  const docRef2025 = doc(db, ARCHIVE_COLLECTION, DOC_2025);
  const docRef2026 = doc(db, ARCHIVE_COLLECTION, DOC_2026);
  const docRef2027 = doc(db, ARCHIVE_COLLECTION, DOC_2027);

  const payload2025: SharedArchiveDoc = sanitizeForFirestore({
    reports: reports2025,
    updatedAt: now,
    updatedAtIso: nowIso,
    updatedBy: userLabel || 'Collaboratore',
  });

  const payload2026: SharedArchiveDoc = sanitizeForFirestore({
    reports: reports2026,
    updatedAt: now,
    updatedAtIso: nowIso,
    updatedBy: userLabel || 'Collaboratore',
  });

  const payload2027: SharedArchiveDoc = sanitizeForFirestore({
    reports: reports2027,
    updatedAt: now,
    updatedAtIso: nowIso,
    updatedBy: userLabel || 'Collaboratore',
  });

  const writes: Promise<void>[] = [
    setDoc(docRef2025, payload2025),
    setDoc(docRef2026, payload2026),
  ];
  if (reports2027.length > 0) {
    writes.push(setDoc(docRef2027, payload2027));
  }

  await Promise.all(writes);
}

/**
 * Scarica l'archivio completo da Cloud Firestore.
 * Se non ancora presente nel cloud, inizializza automaticamente Firestore con i report storici di base (incluso il Report 36 corretto).
 */
export async function fetchSharedArchiveFromCloud(
  userLabel = 'Sistema'
): Promise<HistoricalReportEntry[]> {
  try {
    const docRef2025 = doc(db, ARCHIVE_COLLECTION, DOC_2025);
    const docRef2026 = doc(db, ARCHIVE_COLLECTION, DOC_2026);
    const docRef2027 = doc(db, ARCHIVE_COLLECTION, DOC_2027);

    const [snap2025, snap2026, snap2027] = await Promise.all([
      getDoc(docRef2025),
      getDoc(docRef2026),
      getDoc(docRef2027),
    ]);

    const has2025 = snap2025.exists();
    const has2026 = snap2026.exists();
    const has2027 = snap2027.exists();

    if (!has2025 && !has2026 && !has2027) {
      // Inizializzazione automatica del cloud con i dati storici certificati
      await pushSharedArchiveToCloud(INITIAL_HISTORICAL_REPORTS, userLabel);
      return INITIAL_HISTORICAL_REPORTS;
    }

    const data2025 = has2025 ? ((snap2025.data() as SharedArchiveDoc)?.reports || []) : [];
    const data2026 = has2026 ? ((snap2026.data() as SharedArchiveDoc)?.reports || []) : [];
    const data2027 = has2027 ? ((snap2027.data() as SharedArchiveDoc)?.reports || []) : [];

    const combined = mergeReportEntries([], [...data2025, ...data2026, ...data2027]);
    return combined.length > 0 ? combined : INITIAL_HISTORICAL_REPORTS;
  } catch (err) {
    console.warn('Errore recupero archivio da Cloud Firestore:', err);
    return INITIAL_HISTORICAL_REPORTS;
  }
}

/**
 * Ascolta in tempo reale le modifiche all'archivio storico su Cloud Firestore.
 * Quando un utente su PC sincronizza Google Drive o archivia un nuovo report,
 * tutti gli smartphone Android e altri dispositivi ricevono l'archivio completo in tempo reale.
 */
export function subscribeToSharedArchive(
  onUpdate: (reports: HistoricalReportEntry[], updatedBy: string, updatedAtIso: string) => void,
  onError?: (err: any) => void
): () => void {
  try {
    const docRef2025 = doc(db, ARCHIVE_COLLECTION, DOC_2025);
    const docRef2026 = doc(db, ARCHIVE_COLLECTION, DOC_2026);
    const docRef2027 = doc(db, ARCHIVE_COLLECTION, DOC_2027);

    let cached2025: HistoricalReportEntry[] = INITIAL_HISTORICAL_REPORTS.filter(
      (e) => getEntryYearBucket(e) === '2025'
    );
    let cached2026: HistoricalReportEntry[] = INITIAL_HISTORICAL_REPORTS.filter(
      (e) => getEntryYearBucket(e) === '2026'
    );
    let cached2027: HistoricalReportEntry[] = INITIAL_HISTORICAL_REPORTS.filter(
      (e) => getEntryYearBucket(e) === '2027'
    );

    const notify = (updatedBy: string, updatedAtIso: string) => {
      const combined = mergeReportEntries([], [...cached2025, ...cached2026, ...cached2027]);
      if (combined.length > 0) {
        onUpdate(combined, updatedBy, updatedAtIso);
      }
    };

    const unsub2025 = onSnapshot(
      docRef2025,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as SharedArchiveDoc;
          cached2025 = data.reports || [];
          notify(data.updatedBy, data.updatedAtIso);
        }
      },
      (err) => {
        console.warn('Errore listener archivio 2025 Firestore:', err);
        if (onError) onError(err);
      }
    );

    const unsub2026 = onSnapshot(
      docRef2026,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as SharedArchiveDoc;
          cached2026 = data.reports || [];
          notify(data.updatedBy, data.updatedAtIso);
        }
      },
      (err) => {
        console.warn('Errore listener archivio 2026 Firestore:', err);
        if (onError) onError(err);
      }
    );

    const unsub2027 = onSnapshot(
      docRef2027,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as SharedArchiveDoc;
          cached2027 = data.reports || [];
          notify(data.updatedBy, data.updatedAtIso);
        }
      },
      (err) => {
        console.warn('Errore listener archivio 2027 Firestore:', err);
        if (onError) onError(err);
      }
    );

    return () => {
      unsub2025();
      unsub2026();
      unsub2027();
    };
  } catch (err) {
    console.warn('Impossibile agganciare listener archivio Firestore:', err);
    return () => {};
  }
}
