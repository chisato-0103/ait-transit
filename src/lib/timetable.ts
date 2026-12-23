/**
 * 時刻表ロジック（PHPのdb_functions.phpをTypeScriptに移植）
 */

import shuttleBusTimetableRaw from "@/data/shuttle_bus_timetable.json";
import linimoTimetableRaw from "@/data/linimo_timetable.json";
import aichiKanjoTimetableRaw from "@/data/aichi_kanjo_timetable.json";
import aichiKanjoSpecialRaw from "@/data/aichi_kanjo_special_timetable.json";
import stationsRaw from "@/data/stations.json";
import shuttleScheduleRaw from "@/data/shuttle_schedule.json";
import japaneseHolidaysRaw from "@/data/japanese_holidays.json";
import railHolidayPeriodsRaw from "@/data/rail_holiday_periods.json";

// ============================================================
// 型定義
// ============================================================

export type DiaType = "A" | "B" | "C" | "holiday";
export type DayType = "weekday_green" | "holiday_red";
export type RailLine = "linimo" | "aichi_kanjo";
export type Direction = "to_station" | "to_university";
export type ShuttleDirection = "to_university" | "to_yagusa";
export type LinimoDirection = "to_fujigaoka" | "to_yagusa";
export type AichiKanjoDirection = "to_kozoji" | "to_okazaki";

export interface Station {
  station_code: string;
  station_name: string;
  station_name_en: string;
  order_index: number;
  travel_time_from_yakusa: number;
  line_type: string | null;
}

/** 管理画面から手動で入れる臨時ダイヤの上書き。日付単位でダイヤ種別を差し替える */
export interface DiaOverride {
  operation_date: string;
  dia_type: DiaType;
  memo?: string;
  updated_at: string;
}

export interface ShuttleBusEntry {
  dia_type: string;
  direction: string;
  departure_time: string;
  arrival_time: string;
}

export interface LinimoEntry {
  station_code: string;
  station_name: string;
  direction: string;
  departure_time: string;
  day_type: string;
}

export interface AichiKanjoEntry {
  station_code: string;
  station_name: string;
  direction: string;
  departure_time: string;
  day_type: string;
  terminal: string;
}

/** 日付限定の臨時ダイヤ。通常の土休日ダイヤとの差分だけを持つ */
interface AichiKanjoSpecialDay {
  date: string;
  removed: Omit<AichiKanjoEntry, "day_type">[];
  added: Omit<AichiKanjoEntry, "day_type">[];
}

export interface LinimoOption {
  linimo_departure: string;
  destination_arrival: string;
  transfer_time: number;
  total_time: number;
  linimo_time: number;
}

export interface ShuttleOption {
  shuttle_departure: string;
  shuttle_arrival: string;
  transfer_time: number;
  total_time: number;
}

export interface RouteResult {
  shuttle_departure?: string;
  shuttle_arrival?: string;
  linimo_departure?: string | null;
  linimo_arrival?: string | null;
  destination_arrival?: string;
  transfer_time?: number;
  total_time: number;
  waiting_time: number;
  destination_name?: string;
  origin_name?: string;
  linimo_time?: number;
  linimo_options?: LinimoOption[];
  shuttle_options?: ShuttleOption[];
}

export interface ServiceInfo {
  type: string;
  direction_text: string;
  last: string | null;
  first: string | null;
  next_day_first: string | null;
  next_day_dia_type: DiaType;
  next_day_dia_description: string;
  is_before_service: boolean;
  is_after_service: boolean;
  bg_color: string;
  text_color: string;
}

// ============================================================
// 定数
// ============================================================

export const TRANSFER_TIME_MINUTES = 5;
export const RESULT_LIMIT = 3;
export const DEFAULT_DESTINATION = "fujigaoka";

// 公式の時刻表・運行予定表PDFは「Aダイヤ」等としか表記しておらず、期間や曜日の定義はない。
// 実際にBダイヤの平日やAダイヤの土日もあるため、推測の説明を付けない
export const DIA_TYPE_DESCRIPTIONS: Record<string, string> = {
  A: "Aダイヤ",
  B: "Bダイヤ",
  C: "Cダイヤ",
  holiday: "運休日",
};

// 公式表記に合わせる。リニモ: linimo.jp 駅ページのオレンジ時刻の注記 / 愛環: 全体時刻表の「土・休日運休」
export const DAY_TYPE_DESCRIPTIONS: Record<RailLine, Record<DayType, string>> = {
  linimo: {
    weekday_green: "リニモ 平日ダイヤ",
    holiday_red: "リニモ 土休日・学校休業期間ダイヤ（土日祝と8・9・2・3月の平日）",
  },
  aichi_kanjo: {
    weekday_green: "愛環 平日ダイヤ",
    holiday_red: "愛環 土休日ダイヤ（土日祝）",
  },
};

// ============================================================
// 時刻ユーティリティ
// ============================================================

export function timeToMinutes(time: string): number {
  const parts = time.split(":").map(Number);
  return parts[0] * 60 + parts[1];
}

export function formatTime(time: string): string {
  if (!time) return "";
  const [h, m] = time.split(":");
  return `${String(Number(h)).padStart(2, "0")}:${m}`;
}

export function calculateDuration(start: string, end: string): number {
  return timeToMinutes(end) - timeToMinutes(start);
}

export function addMinutes(time: string, minutes: number): string {
  // 負方向も含めて24時間制に正しく丸める
  const total = ((timeToMinutes(time) + minutes) % 1440 + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
}

export function timeGte(a: string, b: string): boolean {
  return timeToMinutes(a) >= timeToMinutes(b);
}

// ============================================================
// ダイヤ判定
// ============================================================

export const DIA_TYPES: readonly DiaType[] = ["A", "B", "C", "holiday"];

export function isDiaType(value: unknown): value is DiaType {
  return typeof value === "string" && (DIA_TYPES as readonly string[]).includes(value);
}

export function getDiaType(dateStr: string, overrides?: DiaOverride[]): DiaType {
  // 臨時上書きが最優先。日付が重複していれば先頭を採用し、不正なダイヤ種別は無視する
  const override = overrides?.find((o) => o.operation_date === dateStr && isDiaType(o.dia_type));
  if (override) return override.dia_type;

  const schedule = (shuttleScheduleRaw as Array<{ operation_date: string; dia_type: string }>).find(
    (s) => s.operation_date === dateStr
  );
  if (schedule) return schedule.dia_type as DiaType;

  const [y, mo, d] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d));
  const dow = date.getUTCDay();
  const month = mo;
  if (dow === 0) return "holiday";
  if (dow === 6) return "B";
  if ([8, 9, 2, 3].includes(month)) return "C";
  return "A";
}

// 鉄道の平日/土休日はシャトルのダイヤ種別（大学の行事予定）とは無関係に、暦で決まる
const JAPANESE_HOLIDAYS = new Set((japaneseHolidaysRaw as Array<{ date: string }>).map((h) => h.date));

export function isJapaneseHoliday(dateStr: string): boolean {
  return JAPANESE_HOLIDAYS.has(dateStr);
}

function isWeekendOrHoliday(dateStr: string): boolean {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  return dow === 0 || dow === 6 || isJapaneseHoliday(dateStr);
}

// 年末年始など、各社が告知で「土休日ダイヤで運行」とした期間（両端を含む）。日付は YYYY-MM-DD なので文字列比較できる
function isAnnouncedHolidayPeriod(line: RailLine, dateStr: string): boolean {
  return railHolidayPeriodsRaw.some((p) => p.line === line && p.start_date <= dateStr && dateStr <= p.end_date);
}

// リニモのオレンジ時刻は「土休日と8・9・2・3月の平日（学校休業期間）」に運転（linimo.jp 駅ページ）
export function getLinimoDayType(dateStr: string): DayType {
  const month = Number(dateStr.split("-")[1]);
  return isWeekendOrHoliday(dateStr) || [8, 9, 2, 3].includes(month) || isAnnouncedHolidayPeriod("linimo", dateStr)
    ? "holiday_red"
    : "weekday_green";
}

// 愛環の平日のみの便は「土・休日運休」（全体時刻表）。学校の休業期間は関係しない
export function getAichiKanjoDayType(dateStr: string): DayType {
  return isWeekendOrHoliday(dateStr) || isAnnouncedHolidayPeriod("aichi_kanjo", dateStr) ? "holiday_red" : "weekday_green";
}

export function getDayType(line: RailLine, dateStr: string): DayType {
  return line === "linimo" ? getLinimoDayType(dateStr) : getAichiKanjoDayType(dateStr);
}

function nowJST(): Date {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

export function getTodayStr(): string {
  const d = nowJST();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function getTomorrowStr(dateStr: string): string {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(y, mo - 1, d + 1));
  return `${tomorrow.getUTCFullYear()}-${String(tomorrow.getUTCMonth() + 1).padStart(2, "0")}-${String(tomorrow.getUTCDate()).padStart(2, "0")}`;
}

// ============================================================
// データアクセス
// ============================================================

export function getAllStations(): Station[] {
  return (stationsRaw as Station[]).sort((a, b) => a.order_index - b.order_index);
}

const CODE_MAP: Record<string, string> = {
  aikan_umetsubo: "aikanumetubo",
  aikanumetsubo: "aikanumetubo",
  kita_okazaki: "kitaokazaki",
  kitano_masuzuka: "kitanomasuduka",
  kitanomasuzuka: "kitanomasuduka",
  mikawa_kamigo: "mikawakamigo",
  mikawa_toyota: "mikawatoyota",
  shin_uwagoromo: "shinuwagoromo",
  shin_toyota: "shintoyota",
  naka_okazaki: "nakaokazaki",
};

export function getStationByCode(code: string): Station | undefined {
  const normalized = CODE_MAP[code] ?? code;
  return (stationsRaw as Station[]).find((s) => s.station_code === normalized);
}

export function getNextShuttleBuses(
  direction: ShuttleDirection,
  currentTime: string,
  diaType: DiaType,
  limit = 5
): ShuttleBusEntry[] {
  return (shuttleBusTimetableRaw as ShuttleBusEntry[])
    .filter((r) => r.direction === direction && r.dia_type === diaType && timeGte(r.departure_time, currentTime))
    .sort((a, b) => timeToMinutes(a.departure_time) - timeToMinutes(b.departure_time))
    .slice(0, limit);
}

// 八草から高蔵寺方面にある駅（to_kozoji 方向で到達できる駅）
const KOZOJI_SIDE_STATIONS = new Set([
  "yamaguchi", "setoguchi", "setoshi", "nakamizuno", "kozoji",
]);

export function getAichiKanjoDirectionFromYakusa(stationCode: string): AichiKanjoDirection {
  return KOZOJI_SIDE_STATIONS.has(stationCode) ? "to_kozoji" : "to_okazaki";
}

export function getAichiKanjoDirectionToYakusa(stationCode: string): AichiKanjoDirection {
  return KOZOJI_SIDE_STATIONS.has(stationCode) ? "to_okazaki" : "to_kozoji";
}

// 愛知環状鉄道の駅順（岡崎0 → 高蔵寺22）。行先による到達可否判定に使う
const AIKAN_STATION_ORDER = [
  "okazaki", "mutsuna", "nakaokazaki", "kitaokazaki", "daimon", "kitanomasuduka",
  "mikawakamigo", "ekaku", "suenohara", "mikawatoyota", "shinuwagoromo", "shintoyota",
  "aikanumetubo", "shigo", "kaizu", "homi", "sasabara", "yakusa", "yamaguchi",
  "setoguchi", "setoshi", "nakamizuno", "kozoji",
];
const AIKAN_TERMINAL_CODE: Record<string, string> = {
  岡崎: "okazaki",
  高蔵寺: "kozoji",
  北野桝塚: "kitanomasuduka",
  新豊田: "shintoyota",
  瀬戸口: "setoguchi",
  八草: "yakusa",
};

// 行先が目的駅より手前止まりの便（例: 岡崎方面の北野桝塚行き）を除外する
function aikanTrainReaches(entry: AichiKanjoEntry, targetCode: string): boolean {
  const termCode = AIKAN_TERMINAL_CODE[entry.terminal];
  const ti = termCode ? AIKAN_STATION_ORDER.indexOf(termCode) : -1;
  const si = AIKAN_STATION_ORDER.indexOf(targetCode);
  if (ti < 0 || si < 0) return true;
  return entry.direction === "to_okazaki" ? ti <= si : ti >= si;
}

// 臨時ダイヤの日は、通常ダイヤから変更前の便を除いて変更後の便を加える
function getAichiKanjoEntries(dayType: DayType, dateStr?: string): AichiKanjoEntry[] {
  const entries = (aichiKanjoTimetableRaw as AichiKanjoEntry[]).filter((r) => r.day_type === dayType);
  const special = (aichiKanjoSpecialRaw as AichiKanjoSpecialDay[]).find((s) => s.date === dateStr);
  if (!special) return entries;

  const key = (r: Omit<AichiKanjoEntry, "day_type">) =>
    `${r.station_code}|${r.direction}|${timeToMinutes(r.departure_time)}|${r.terminal}`;
  const removed = new Set(special.removed.map(key));
  return [
    ...entries.filter((r) => !removed.has(key(r))),
    ...special.added.map((r) => ({ ...r, day_type: dayType })),
  ];
}

export function getNextAichiKanjoTrains(
  stationCode: string,
  direction: AichiKanjoDirection,
  currentTime: string,
  dayType: DayType,
  limit = 5,
  targetCode?: string,
  dateStr?: string
): AichiKanjoEntry[] {
  const normalized = CODE_MAP[stationCode] ?? stationCode;
  const searchTime = currentTime.length === 5 ? currentTime + ":00" : currentTime;
  return getAichiKanjoEntries(dayType, dateStr)
    .filter(
      (r) =>
        r.station_code === normalized &&
        r.direction === direction &&
        timeGte(r.departure_time, searchTime) &&
        (!targetCode || aikanTrainReaches(r, targetCode))
    )
    .sort((a, b) => timeToMinutes(a.departure_time) - timeToMinutes(b.departure_time))
    .slice(0, limit);
}

export function getNextLinimoTrains(
  stationCode: string,
  direction: LinimoDirection,
  currentTime: string,
  dayType: DayType,
  limit = 5
): LinimoEntry[] {
  const searchTime = currentTime.length === 5 ? currentTime + ":00" : currentTime;
  return (linimoTimetableRaw as LinimoEntry[])
    .filter((r) => r.station_code === stationCode && r.direction === direction && r.day_type === dayType && timeGte(r.departure_time, searchTime))
    .sort((a, b) => timeToMinutes(a.departure_time) - timeToMinutes(b.departure_time))
    .slice(0, limit);
}

export function getLastShuttleBus(direction: ShuttleDirection, diaType: DiaType): ShuttleBusEntry | undefined {
  return (shuttleBusTimetableRaw as ShuttleBusEntry[])
    .filter((r) => r.direction === direction && r.dia_type === diaType)
    .sort((a, b) => timeToMinutes(b.departure_time) - timeToMinutes(a.departure_time))[0];
}

export function getFirstShuttleBus(direction: ShuttleDirection, diaType: DiaType): ShuttleBusEntry | undefined {
  return (shuttleBusTimetableRaw as ShuttleBusEntry[])
    .filter((r) => r.direction === direction && r.dia_type === diaType)
    .sort((a, b) => timeToMinutes(a.departure_time) - timeToMinutes(b.departure_time))[0];
}

// ============================================================
// ルート計算
// ============================================================

export function calculateUniversityToStation(
  destinationCode: string,
  currentTime: string,
  diaType: DiaType,
  dayType: DayType,
  limit = RESULT_LIMIT,
  dateStr?: string
): RouteResult[] {
  const dest = getStationByCode(destinationCode);
  if (!dest) return [];

  if (destinationCode === "yakusa") {
    const shuttles = getNextShuttleBuses("to_yagusa", currentTime, diaType, limit);
    return shuttles.map((s) => ({
      shuttle_departure: formatTime(s.departure_time),
      shuttle_arrival: formatTime(s.arrival_time),
      linimo_departure: null,
      destination_arrival: formatTime(s.arrival_time),
      transfer_time: 0,
      total_time: calculateDuration(s.departure_time, s.arrival_time),
      waiting_time: calculateDuration(currentTime, s.departure_time),
      destination_name: dest.station_name,
    }));
  }

  if (dest.line_type === "aichi_kanjo") {
    const dirFromYakusa = getAichiKanjoDirectionFromYakusa(destinationCode);
    const travelTime = dest.travel_time_from_yakusa;
    const shuttles = getNextShuttleBuses("to_yagusa", currentTime, diaType, Math.max(10, limit));
    const routes: RouteResult[] = [];

    for (const shuttle of shuttles) {
      const yagusaArrival = shuttle.arrival_time;
      const minTrainTime = addMinutes(yagusaArrival, TRANSFER_TIME_MINUTES);
      const trainOpts = getNextAichiKanjoTrains("yakusa", dirFromYakusa, minTrainTime, dayType, 3, dest.station_code, dateStr);
      if (!trainOpts.length) continue;

      const train = trainOpts[0];
      const destArrival = addMinutes(train.departure_time, travelTime);

      routes.push({
        shuttle_departure: formatTime(shuttle.departure_time),
        shuttle_arrival: formatTime(yagusaArrival),
        linimo_departure: formatTime(train.departure_time),
        destination_arrival: formatTime(destArrival),
        transfer_time: calculateDuration(yagusaArrival, train.departure_time),
        total_time: calculateDuration(currentTime, destArrival),
        waiting_time: calculateDuration(currentTime, shuttle.departure_time),
        destination_name: dest.station_name,
        linimo_options: trainOpts.map((opt) => {
          const optDest = addMinutes(opt.departure_time, travelTime);
          return {
            linimo_departure: formatTime(opt.departure_time),
            destination_arrival: formatTime(optDest),
            transfer_time: calculateDuration(yagusaArrival, opt.departure_time),
            total_time: calculateDuration(currentTime, optDest),
            linimo_time: travelTime,
          };
        }),
      });
      if (routes.length >= limit) break;
    }
    return routes;
  }

  const linimoTravelTime = dest.travel_time_from_yakusa;
  const shuttles = getNextShuttleBuses("to_yagusa", currentTime, diaType, Math.max(10, limit));
  const routes: RouteResult[] = [];

  for (const shuttle of shuttles) {
    const yagusaArrival = shuttle.arrival_time;
    const minLinimoTime = addMinutes(yagusaArrival, TRANSFER_TIME_MINUTES);
    const linimoOpts3 = getNextLinimoTrains("yakusa", "to_fujigaoka", minLinimoTime, dayType, 3);
    if (!linimoOpts3.length) continue;

    const linimo = linimoOpts3[0];
    const destArrival = addMinutes(linimo.departure_time, linimoTravelTime);

    routes.push({
      shuttle_departure: formatTime(shuttle.departure_time),
      shuttle_arrival: formatTime(yagusaArrival),
      linimo_departure: formatTime(linimo.departure_time),
      destination_arrival: formatTime(destArrival),
      transfer_time: calculateDuration(yagusaArrival, linimo.departure_time),
      total_time: calculateDuration(currentTime, destArrival),
      waiting_time: calculateDuration(currentTime, shuttle.departure_time),
      destination_name: dest.station_name,
      linimo_options: linimoOpts3.map((opt) => {
        const optDest = addMinutes(opt.departure_time, linimoTravelTime);
        return {
          linimo_departure: formatTime(opt.departure_time),
          destination_arrival: formatTime(optDest),
          transfer_time: calculateDuration(yagusaArrival, opt.departure_time),
          total_time: calculateDuration(currentTime, optDest),
          linimo_time: linimoTravelTime,
        };
      }),
    });
    if (routes.length >= limit) break;
  }
  return routes;
}

export function calculateStationToUniversity(
  originCode: string,
  currentTime: string,
  diaType: DiaType,
  dayType: DayType,
  limit = RESULT_LIMIT,
  dateStr?: string
): RouteResult[] {
  const originInfo = getStationByCode(originCode);
  if (!originInfo) return [];

  if (originInfo.line_type === "aichi_kanjo") {
    const dirToYakusa = getAichiKanjoDirectionToYakusa(originCode);
    const travelTime = originInfo.travel_time_from_yakusa;
    const trains = getNextAichiKanjoTrains(originCode, dirToYakusa, currentTime, dayType, Math.max(30, limit), "yakusa", dateStr);
    const routes: RouteResult[] = [];

    for (const train of trains) {
      const originDeparture = train.departure_time;
      const yagusaArrival = addMinutes(originDeparture, travelTime);
      const minShuttleTime = addMinutes(yagusaArrival, TRANSFER_TIME_MINUTES);
      const shuttles = getNextShuttleBuses("to_university", minShuttleTime, diaType, 3);
      if (!shuttles.length) continue;

      const shuttle = shuttles[0];
      routes.push({
        linimo_departure: formatTime(originDeparture),
        linimo_arrival: formatTime(yagusaArrival),
        shuttle_departure: formatTime(shuttle.departure_time),
        shuttle_arrival: formatTime(shuttle.arrival_time),
        transfer_time: calculateDuration(yagusaArrival, shuttle.departure_time),
        total_time: calculateDuration(originDeparture, shuttle.arrival_time),
        waiting_time: calculateDuration(currentTime, originDeparture),
        linimo_time: travelTime,
        origin_name: originInfo.station_name,
        shuttle_options: shuttles.map((opt) => ({
          shuttle_departure: formatTime(opt.departure_time),
          shuttle_arrival: formatTime(opt.arrival_time),
          transfer_time: calculateDuration(yagusaArrival, opt.departure_time),
          total_time: calculateDuration(currentTime, opt.arrival_time),
        })),
      });
      if (routes.length >= limit) break;
    }
    return routes;
  }

  const linimoTravelTime = originInfo.travel_time_from_yakusa;
  const linimoTrains = getNextLinimoTrains(originCode, "to_yagusa", currentTime, dayType, Math.max(30, limit));

  const routes: RouteResult[] = [];
  for (const linimo of linimoTrains) {
    const originDeparture = linimo.departure_time;
    const yagusaArrival = addMinutes(originDeparture, linimoTravelTime);

    const minShuttleTime = addMinutes(yagusaArrival, TRANSFER_TIME_MINUTES);
    const shuttles = getNextShuttleBuses("to_university", minShuttleTime, diaType, 3);
    if (!shuttles.length) continue;

    const shuttle = shuttles[0];
    routes.push({
      linimo_departure: formatTime(originDeparture),
      linimo_arrival: formatTime(yagusaArrival),
      shuttle_departure: formatTime(shuttle.departure_time),
      shuttle_arrival: formatTime(shuttle.arrival_time),
      transfer_time: calculateDuration(yagusaArrival, shuttle.departure_time),
      total_time: calculateDuration(originDeparture, shuttle.arrival_time),
      waiting_time: calculateDuration(currentTime, originDeparture),
      linimo_time: linimoTravelTime,
      origin_name: originInfo.station_name,
      shuttle_options: shuttles.map((opt) => ({
        shuttle_departure: formatTime(opt.departure_time),
        shuttle_arrival: formatTime(opt.arrival_time),
        transfer_time: calculateDuration(yagusaArrival, opt.departure_time),
        total_time: calculateDuration(currentTime, opt.arrival_time),
      })),
    });
    if (routes.length >= limit) break;
  }
  return routes;
}

export function calculateYagusaToUniversity(
  currentTime: string,
  diaType: DiaType,
  limit = RESULT_LIMIT
): RouteResult[] {
  const shuttles = getNextShuttleBuses("to_university", currentTime, diaType, 3);
  return shuttles.slice(0, limit).map((shuttle, idx) => ({
    origin_name: "八草駅",
    destination_name: "愛知工業大学",
    shuttle_departure: formatTime(shuttle.departure_time),
    shuttle_arrival: formatTime(shuttle.arrival_time),
    linimo_departure: null,
    linimo_arrival: null,
    linimo_time: 0,
    transfer_time: 0,
    waiting_time: calculateDuration(currentTime, shuttle.departure_time),
    total_time: calculateDuration(shuttle.departure_time, shuttle.arrival_time),
    shuttle_options: shuttles.slice(idx).map((opt) => ({
      shuttle_departure: formatTime(opt.departure_time),
      shuttle_arrival: formatTime(opt.arrival_time),
      transfer_time: 0,
      total_time: calculateDuration(opt.departure_time, opt.arrival_time),
    })),
  }));
}

// A・Bダイヤは7:55〜10:45に時刻表掲載外の臨時シャトルバスが往復運行
// （公式PDF access_yakusa_time_20260401.pdf 注記※2。時刻は非公表のため表示対象外）
export function isExtraShuttleWindow(diaType: DiaType, currentTime: string): boolean {
  if (diaType !== "A" && diaType !== "B") return false;
  const now = timeToMinutes(currentTime);
  return now >= timeToMinutes("7:55") && now <= timeToMinutes("10:45");
}

export function buildServiceInfo(
  direction: Direction,
  diaType: DiaType,
  nextDayDiaType: DiaType,
  currentTime: string
): ServiceInfo {
  const shuttleDir: ShuttleDirection = direction === "to_station" ? "to_yagusa" : "to_university";
  const dirText = direction === "to_station" ? "八草駅行き" : "大学行き";
  const last = getLastShuttleBus(shuttleDir, diaType);
  const first = getFirstShuttleBus(shuttleDir, diaType);
  const nextFirst = getFirstShuttleBus(shuttleDir, nextDayDiaType);
  const currentHour = parseInt(currentTime.split(":")[0], 10);
  const isAfterService = last
    ? timeToMinutes(currentTime) > timeToMinutes(last.departure_time)
    : currentHour >= 22;

  return {
    type: "shuttle",
    direction_text: dirText,
    last: last ? formatTime(last.departure_time) : null,
    first: first ? formatTime(first.departure_time) : null,
    next_day_first: nextFirst ? formatTime(nextFirst.departure_time) : null,
    next_day_dia_type: nextDayDiaType,
    next_day_dia_description: DIA_TYPE_DESCRIPTIONS[nextDayDiaType] ?? `ダイヤ${nextDayDiaType}`,
    is_before_service: currentHour < 8,
    is_after_service: isAfterService,
    bg_color: isAfterService ? "#1e3a5f" : "#0052a3",
    text_color: "#ffffff",
  };
}
