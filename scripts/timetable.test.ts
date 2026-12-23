// timetable.ts の回帰テスト。実行: npm test（npx tsx scripts/timetable.test.ts）
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  timeToMinutes,
  addMinutes,
  formatTime,
  getDiaType,
  getDayType,
  isJapaneseHoliday,
  getAllStations,
  getNextLinimoTrains,
  getNextAichiKanjoTrains,
  getNextShuttleBuses,
  getLastShuttleBus,
  calculateUniversityToStation,
  calculateStationToUniversity,
  isExtraShuttleWindow,
  DIA_TYPE_DESCRIPTIONS,
  type DiaOverride,
  type DiaType,
} from "../src/lib/timetable";

let count = 0;
function test(name: string, fn: () => void) {
  fn();
  count++;
  console.log(`ok ${count} - ${name}`);
}

// ---- 時刻ユーティリティ ----
test("timeToMinutes はゼロ埋めなし表記を扱える", () => {
  assert.equal(timeToMinutes("5:31:00"), 331);
  assert.equal(timeToMinutes("0:07:00"), 7);
  assert.equal(timeToMinutes("23:45"), 1425);
});
test("addMinutes は日付またぎで24時間制に丸める", () => {
  assert.equal(addMinutes("23:50:00", 20), "00:10:00");
  assert.equal(addMinutes("00:10:00", -20), "23:50:00");
});
test("formatTime はゼロ埋めする", () => {
  assert.equal(formatTime("5:31:00"), "05:31");
});

// ---- ダイヤ判定（FY2026運行カレンダー） ----
test("運行カレンダー: 平日授業期間=A / 6月の土曜=休 / 8月の休業期間平日=C", () => {
  assert.equal(getDiaType("2026-06-12"), "A");
  assert.equal(getDiaType("2026-06-13"), "holiday");
  assert.equal(getDiaType("2026-08-17"), "C");
});
// 鉄道の平日/土休日は暦で決まり、シャトルのダイヤ種別（大学の行事予定）とは無関係
test("リニモ: 土日祝と8・9・2・3月の平日が土休日ダイヤ（linimo.jp のオレンジ時刻の定義）", () => {
  assert.equal(getDayType("linimo", "2026-06-12"), "weekday_green"); // 平日・A
  assert.equal(getDayType("linimo", "2026-04-01"), "weekday_green"); // 4月の平日・C
  assert.equal(getDayType("linimo", "2026-11-05"), "weekday_green"); // 平日・B
  assert.equal(getDayType("linimo", "2026-12-28"), "weekday_green"); // 平日・シャトル運休
  assert.equal(getDayType("linimo", "2026-08-17"), "holiday_red");   // 8月の平日・C
  assert.equal(getDayType("linimo", "2026-09-24"), "holiday_red");   // 9月の平日・A
  assert.equal(getDayType("linimo", "2027-02-01"), "holiday_red");   // 2月の平日・A
  assert.equal(getDayType("linimo", "2026-10-10"), "holiday_red");   // 大学祭の土曜・A
  assert.equal(getDayType("linimo", "2026-11-03"), "holiday_red");   // 祝日・A
});
test("愛環: 土日祝だけが土休日ダイヤ（学校休業期間は関係しない）", () => {
  assert.equal(getDayType("aichi_kanjo", "2026-06-12"), "weekday_green");
  assert.equal(getDayType("aichi_kanjo", "2026-08-17"), "weekday_green"); // 8月の平日・C
  assert.equal(getDayType("aichi_kanjo", "2026-09-24"), "weekday_green");
  assert.equal(getDayType("aichi_kanjo", "2027-03-04"), "weekday_green"); // 平日・B
  assert.equal(getDayType("aichi_kanjo", "2026-10-11"), "holiday_red");   // 大学祭の日曜・A
  assert.equal(getDayType("aichi_kanjo", "2026-09-22"), "holiday_red");   // 国民の休日
  assert.equal(getDayType("aichi_kanjo", "2027-03-22"), "holiday_red");   // 振替休日
});
// 各社の年末年始告知どおり、期間内は平日でも土休日ダイヤになる
test("リニモ: 2026年度の年末年始は12/29〜1/3が土休日ダイヤ", () => {
  assert.equal(getDayType("linimo", "2026-12-28"), "weekday_green");
  for (const d of ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]) {
    assert.equal(getDayType("linimo", d), "holiday_red", d);
  }
  assert.equal(getDayType("linimo", "2027-01-04"), "weekday_green");
});
test("愛環: 2026年度の年末年始は12/30〜1/3が土休日ダイヤ（12/29は平日ダイヤ）", () => {
  assert.equal(getDayType("aichi_kanjo", "2026-12-29"), "weekday_green");
  for (const d of ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]) {
    assert.equal(getDayType("aichi_kanjo", d), "holiday_red", d);
  }
  assert.equal(getDayType("aichi_kanjo", "2027-01-04"), "weekday_green");
});
test("鉄道の平日/土休日はシャトルの臨時上書きの影響を受けない", () => {
  const dia = getDiaType("2026-06-12", [override("2026-06-12", "holiday")]);
  assert.equal(dia, "holiday");
  assert.equal(getDayType("linimo", "2026-06-12"), "weekday_green");
  assert.equal(getDayType("aichi_kanjo", "2026-06-12"), "weekday_green");
});
test("祝日データがシャトル運行カレンダーの最終日の年まで収録されている", () => {
  const schedule = JSON.parse(readFileSync("src/data/shuttle_schedule.json", "utf-8")) as Array<{ operation_date: string }>;
  const holidays = JSON.parse(readFileSync("src/data/japanese_holidays.json", "utf-8")) as Array<{ date: string }>;
  // 範囲外の祝日は平日扱いになってしまうので、運行カレンダー更新時にここで止める
  const lastYear = schedule.map((r) => r.operation_date).sort().at(-1)!.slice(0, 4);
  const inYear = holidays.filter((h) => h.date.startsWith(`${lastYear}-`)).length;
  assert.ok(inYear >= 15, `${lastYear}年の祝日が ${inYear} 日しか収録されていない（build-japanese-holidays.mjs で再生成）`);
  assert.ok(isJapaneseHoliday("2026-11-23"));
  assert.ok(!isJapaneseHoliday("2026-11-24"));
});
test("愛環: 平日のみのJR直通便は8月の平日に出て、土休日には出ない", () => {
  const trains = (date: string) =>
    getNextAichiKanjoTrains("setoshi", "to_okazaki", "0:00:00", getDayType("aichi_kanjo", date), 500).length;
  assert.ok(trains("2026-08-17") > trains("2026-08-16"), "8月の平日が土休日と同じ本数になっている");
});
// 公式PDFにダイヤ種別の定義はないため、期間・曜日を推測した説明を付けない
test("ダイヤ説明は公式表記どおり種別名だけにする", () => {
  assert.deepEqual(DIA_TYPE_DESCRIPTIONS, { A: "Aダイヤ", B: "Bダイヤ", C: "Cダイヤ", holiday: "運休日" });
});
// 曜日から機械的に決めず、公式運行予定表（access_yakusa*.pdf）どおりであること
test("行事日は土日でも運行する", () => {
  assert.equal(getDiaType("2026-10-10"), "A");   // 大学祭（土）
  assert.equal(getDiaType("2026-10-11"), "A");   // 大学祭（日）
  assert.equal(getDiaType("2026-11-07"), "B");   // 土曜のBダイヤ
  assert.equal(getDiaType("2027-01-16"), "A");   // 大学入学共通テスト（土）
});
test("平日でも運行予定表が休なら運休扱いにする", () => {
  assert.equal(getDiaType("2026-05-28"), "holiday");
});
test("土曜はBダイヤで運行する日がある（全休ではない）", () => {
  const rows = JSON.parse(readFileSync("src/data/shuttle_schedule.json", "utf-8")) as Array<{ operation_date: string; dia_type: string }>;
  const sat = rows.filter((r) => new Date(`${r.operation_date}T00:00:00Z`).getUTCDay() === 6);
  assert.equal(sat.length, 52);
  assert.ok(sat.some((r) => r.dia_type === "B"), "土曜にBダイヤの日が1日もない");
  assert.ok(rows.some((r) => r.dia_type === "B"), "運行予定表にBダイヤが1日もない");
});

// ---- 臨時ダイヤ上書き ----
function override(date: string, dia: string, memo?: string): DiaOverride {
  return { operation_date: date, dia_type: dia as DiaOverride["dia_type"], memo, updated_at: "2026-09-06T09:00:00+09:00" };
}

test("上書きがある日はカレンダーより上書きが優先される", () => {
  assert.equal(getDiaType("2026-06-12"), "A");
  assert.equal(getDiaType("2026-06-12", [override("2026-06-12", "B")]), "B");
});
test("上書きが空・日付不一致なら既存の判定のまま", () => {
  assert.equal(getDiaType("2026-06-12", []), "A");
  assert.equal(getDiaType("2026-06-12", [override("2026-06-15", "C")]), "A");
});
test("不正なダイヤ種別の上書きは無視される", () => {
  assert.equal(getDiaType("2026-06-12", [override("2026-06-12", "X")]), "A");
});
test("同じ日付が重複したら先頭の行を採用する", () => {
  assert.equal(getDiaType("2026-06-12", [override("2026-06-12", "C"), override("2026-06-12", "B")]), "C");
});
test("holidayへの上書きはその日を全便運休にする", () => {
  const dia = getDiaType("2026-06-12", [override("2026-06-12", "holiday", "臨時休講のため運休")]);
  assert.equal(getNextShuttleBuses("to_university", "0:00:00", dia, 5).length, 0);
  assert.equal(getLastShuttleBus("to_yagusa", dia), undefined);
});
test("A→Bに上書きした日の乗継計算はBダイヤの便を返す", () => {
  const dia = getDiaType("2026-06-12", [override("2026-06-12", "B")]);
  assert.equal(dia, "B");
  const busTimes = (d: DiaType) =>
    new Set(getNextShuttleBuses("to_university", "0:00:00", d, 500).map((b) => formatTime(b.departure_time)));
  const r = calculateStationToUniversity("setoshi", "11:00:00", dia, "holiday_red", 1)[0];
  assert.ok(r?.shuttle_departure);
  // 実際にBダイヤの時刻表にある便が選ばれ、Aダイヤのままの結果とは異なること
  assert.ok(busTimes("B").has(r.shuttle_departure));
  assert.ok(!busTimes("A").has(r.shuttle_departure));
  const asIsA = calculateStationToUniversity("setoshi", "11:00:00", "A", "weekday_green", 1)[0];
  assert.notEqual(r.shuttle_departure, asIsA.shuttle_departure);
});

// ---- 駅マスタと時刻表データの整合 ----
// 大門が時刻表にだけ存在して駅マスタから漏れていたため、双方向で突き合わせる
test("愛環の駅マスタと時刻表データの駅がそろっている", () => {
  const master = new Set(getAllStations().filter((s) => s.line_type === "aichi_kanjo").map((s) => s.station_code));
  const rows = JSON.parse(readFileSync("src/data/aichi_kanjo_timetable.json", "utf-8")) as Array<{ station_code: string }>;
  const inData = new Set(rows.map((r) => r.station_code));
  inData.delete("yakusa"); // 八草は結節点なので line_type を持たない
  assert.deepEqual([...inData].filter((c) => !master.has(c)).sort(), [], "時刻表にあるが駅マスタにない駅");
  assert.deepEqual([...master].filter((c) => !inData.has(c)).sort(), [], "駅マスタにあるが時刻表にない駅");
  assert.equal(master.size, 22); // 愛環23駅から結節点の八草を除いた数
});

// ---- リニモ（公式照合済みの既知値） ----
test("八草発藤が丘方面の平日始発は5:30", () => {
  const t = getNextLinimoTrains("yakusa", "to_fujigaoka", "0:00:00", "weekday_green", 1);
  assert.equal(t[0].departure_time, "5:30:00");
});
test("八草発藤が丘方面の平日終発は23:45（以降は0件）", () => {
  assert.equal(getNextLinimoTrains("yakusa", "to_fujigaoka", "23:46:00", "weekday_green", 1).length, 0);
});
test("休日7時台は平日とダイヤが異なる", () => {
  const wk = getNextLinimoTrains("yakusa", "to_fujigaoka", "7:30:00", "weekday_green", 1)[0].departure_time;
  const hd = getNextLinimoTrains("yakusa", "to_fujigaoka", "7:30:00", "holiday_red", 1)[0].departure_time;
  assert.notEqual(wk, hd);
});

// ---- 愛環（曜日・行先到達判定） ----
test("高蔵寺発の土休日運休便（赤時刻）は休日に出ない", () => {
  const wk = getNextAichiKanjoTrains("kozoji", "to_okazaki", "6:00:00", "weekday_green", 5).map((t) => t.departure_time);
  const hd = getNextAichiKanjoTrains("kozoji", "to_okazaki", "6:00:00", "holiday_red", 5).map((t) => t.departure_time);
  assert.notDeepEqual(wk, hd);
});
test("八草23時台の岡崎方面は北野桝塚行きのみ → 岡崎には到達不可", () => {
  const all = getNextAichiKanjoTrains("yakusa", "to_okazaki", "23:00:00", "weekday_green", 5);
  assert.ok(all.length > 0 && all.every((t) => t.terminal === "北野桝塚"));
  const reachable = getNextAichiKanjoTrains("yakusa", "to_okazaki", "23:00:00", "weekday_green", 5, "okazaki");
  assert.equal(reachable.length, 0);
});
test("北野桝塚行きでも手前の駅（三河上郷）へは到達可", () => {
  const r = getNextAichiKanjoTrains("yakusa", "to_okazaki", "23:00:00", "weekday_green", 5, "mikawakamigo");
  assert.ok(r.length > 0);
});
test("駅コードの正規化（kita_okazaki → kitaokazaki）", () => {
  const r = getNextAichiKanjoTrains("kita_okazaki", "to_kozoji", "12:00:00", "weekday_green", 1);
  assert.ok(r.length > 0);
});

// ---- 愛環の臨時ダイヤ（大学入学共通テスト。公式の臨時時刻表PDF照合済みの既知値） ----
const kozojiDepartures = (from: string, date?: string) =>
  getNextAichiKanjoTrains("kozoji", "to_okazaki", from, "holiday_red", 4, "yakusa", date).map((t) => formatTime(t.departure_time));
test("共通テスト1日目は高蔵寺発が 18:29・18:45・19:01・19:17 に変わる", () => {
  assert.deepEqual(kozojiDepartures("18:24:00", "2027-01-16"), ["18:29", "18:45", "19:01", "19:17"]);
});
test("共通テスト2日目は高蔵寺発が 17:57・18:13・18:29・18:45 に変わる", () => {
  assert.deepEqual(kozojiDepartures("17:51:00", "2027-01-17"), ["17:57", "18:13", "18:29", "18:45"]);
});
test("共通テスト以外の日と日付なしは通常の土休日ダイヤのまま", () => {
  const normal = ["18:41", "18:55", "19:11", "19:27"];
  assert.deepEqual(kozojiDepartures("18:24:00", "2027-01-23"), normal);
  assert.deepEqual(kozojiDepartures("18:24:00"), normal);
});
test("臨時列車（八草止）は八草より先の駅への便として出ない", () => {
  const at1917 = (target: string) =>
    getNextAichiKanjoTrains("kozoji", "to_okazaki", "19:17:00", "holiday_red", 1, target, "2027-01-16")[0];
  assert.equal(at1917("yakusa").terminal, "八草");
  assert.equal(formatTime(at1917("homi").departure_time), "19:27");
});
test("共通テスト1日目の高蔵寺→大学の乗継に臨時ダイヤが使われる", () => {
  const r = calculateStationToUniversity("kozoji", "18:24:00", "A", "holiday_red", 1, "2027-01-16")[0];
  assert.equal(r.linimo_departure, "18:29");
  assert.equal(r.shuttle_departure, "19:00");
});
test("臨時ダイヤの取り消し便は通常ダイヤに実在し、全駅の便数が公式PDFと一致する", () => {
  type Row = { station_code: string; direction: "to_kozoji" | "to_okazaki"; departure_time: string };
  const special = JSON.parse(readFileSync("src/data/aichi_kanjo_special_timetable.json", "utf-8")) as Array<{ date: string; removed: Row[]; added: Row[] }>;
  const stations = [...getAllStations().filter((s) => s.line_type === "aichi_kanjo").map((s) => s.station_code), "yakusa"];
  for (const { date, removed } of special) {
    for (const r of removed) {
      const at = (d?: string) =>
        getNextAichiKanjoTrains(r.station_code, r.direction, r.departure_time, "holiday_red", 1, undefined, d)[0]?.departure_time;
      assert.equal(formatTime(at() ?? ""), formatTime(r.departure_time), `${date} ${r.station_code} ${r.departure_time}`);
      assert.notEqual(formatTime(at(date) ?? ""), formatTime(r.departure_time), `${date} ${r.station_code} ${r.departure_time}`);
    }
    const total = stations.flatMap((s) =>
      (["to_kozoji", "to_okazaki"] as const).flatMap((d) => getNextAichiKanjoTrains(s, d, "0:00:00", "holiday_red", 500, undefined, date))
    ).length;
    assert.equal(total, 2873, date); // PDFの発車時刻の総数（終着駅の到着は除く）
  }
  assert.deepEqual(special.map((s) => s.date), ["2027-01-16", "2027-01-17"]);
});

// ---- シャトルバス ----
test("Aダイヤの始発8:00・八草行き終バス21:45（公式PDF照合済み）", () => {
  assert.equal(getNextShuttleBuses("to_university", "0:00:00", "A", 1)[0].departure_time, "08:00:00");
  assert.equal(getLastShuttleBus("to_yagusa", "A")?.departure_time, "21:45:00");
});
test("臨時バス案内はA/Bダイヤの7:55〜10:45のみ", () => {
  assert.equal(isExtraShuttleWindow("A", "7:55:00"), true);
  assert.equal(isExtraShuttleWindow("A", "7:54:00"), false);
  assert.equal(isExtraShuttleWindow("A", "10:46:00"), false);
  assert.equal(isExtraShuttleWindow("C", "9:00:00"), false);
});

// ---- 乗継計算 ----
test("大学→藤が丘: バス到着+乗換5分以降のリニモに乗る", () => {
  const r = calculateUniversityToStation("fujigaoka", "12:00:00", "A", "weekday_green", 1)[0];
  assert.equal(r.shuttle_departure, "12:00");
  assert.equal(r.shuttle_arrival, "12:05");
  const linimoDep = timeToMinutes(r.linimo_departure!);
  assert.ok(linimoDep >= timeToMinutes(r.shuttle_arrival!) + 5);
});
test("瀬戸市→大学: 電車→八草→バスの順で時刻が進む", () => {
  const r = calculateStationToUniversity("setoshi", "7:00:00", "A", "weekday_green", 1)[0];
  assert.ok(timeToMinutes(r.linimo_arrival!) > timeToMinutes(r.linimo_departure!));
  assert.ok(timeToMinutes(r.shuttle_departure!) >= timeToMinutes(r.linimo_arrival!) + 5);
});

console.log(`\n${count}件すべて成功`);
