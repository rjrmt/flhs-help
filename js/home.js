(() => {
  const TZ = "America/New_York";
  const CALENDAR_CSV_URL = "data/calendar-2026-2027.csv";
  const BELL_CSV_URL = "data/bell-schedule.csv";
  const TESTING_CSV_URL = "data/academic-testing-2026-2027.csv";
  const MEDIA_JSON_URL = "data/media-center.json";

  const dayBubble = document.getElementById("day-bubble");
  const clockBubble = document.getElementById("clock-bubble");
  const mediaBubble = document.getElementById("media-bubble");
  const mediaBubblePill = document.getElementById("media-bubble-pill");
  const mediaBubbleDetail = document.getElementById("media-bubble-detail");
  const mediaBubbleFacts = document.getElementById("media-bubble-facts");
  const bellBubble = document.getElementById("bell-bubble");
  const bellEyebrow = document.getElementById("bell-eyebrow");
  const bellCountNum = document.getElementById("bell-count-num");
  const bellCountUnit = document.getElementById("bell-count-unit");
  const bellNext = document.getElementById("bell-next");
  const bellDetail = document.getElementById("bell-detail");
  const bellModal = document.getElementById("bell-schedule-modal");
  const bellModalBody = document.getElementById("bell-modal-body");
  const bellModalPanel = bellModal?.querySelector(".modal-panel") || null;
  const bellModalClose = bellModal?.querySelector(".modal-close") || null;

  /** @type {Map<string, { date: string, dayOfWeek: string, dayType: string, notes: string }>} */
  let calendarByDate = new Map();
  /** @type {Map<string, Array<{ date: string, category: string, title: string, details: string }>>} */
  let testingByDate = new Map();
  /** False until the calendar CSV has been parsed into calendarByDate. */
  let calendarReady = false;

  /**
   * @typedef {{ dayType: string, block: string, period: string, label: string, startMin: number, endMin: number, lunchTrack: string, buildings: string, notes: string }} BellRow
   */
  /** @type {Map<string, BellRow[]>} */
  let bellByDayType = new Map();

  /** @type {{ tone: string, exam: boolean, status: string|null, dayType: string|null, notes: string } | null} */
  let currentDayInfo = null;

  /** @type {any} */
  let mediaCfg = null;
  /** @type {ReturnType<typeof window.flhsMediaCenterStatus.createEngine> | null} */
  let mediaStatusEngine = null;
  let lastMediaRefreshMin = -1;

  /** Temporary greeting override from easter eggs (clears on timeout). */
  let eggGreeting = null;
  let eggGreetingTimer = 0;
  /** Last clock special-minute key shown (avoids toast spam every second). */
  let lastClockEggKey = "";

  let bellModalOpen = false;
  /** @type {Element | null} */
  let bellModalReturnFocus = null;
  let lastModalHighlightMin = -1;

  /** Normalize any Y-M-D / M/D/Y-ish value to zero-padded ISO `YYYY-MM-DD`. */
  function toIsoDateKey(value) {
    const raw = String(value || "").trim();
    const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
    }
    const us = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (us) {
      return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
    }
    return raw;
  }

  function easternParts(date = new Date()) {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
      timeZoneName: "short",
    });

    const parts = Object.fromEntries(
      fmt.formatToParts(date).map((p) => [p.type, p.value])
    );

    return {
      // Always pad — some engines omit leading zeros even with month/day "2-digit".
      isoDate: toIsoDateKey(`${parts.year}-${parts.month}-${parts.day}`),
      weekday: parts.weekday,
      hour: parts.hour,
      minute: parts.minute,
      second: parts.second,
      dayPeriod: parts.dayPeriod,
      timeZoneName: parts.timeZoneName,
      monthLong: new Intl.DateTimeFormat("en-US", {
        timeZone: TZ,
        month: "long",
      }).format(date),
      dayNum: String(Number(parts.day)),
      year: parts.year,
    };
  }

  /** Minutes since midnight in America/New_York. */
  function easternMinutesNow(date = new Date()) {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(date).map((p) => [p.type, p.value])
    );
    // Some engines emit "24" for midnight with hour12:false — normalize to 0.
    const hour = Number(parts.hour) % 24;
    return hour * 60 + Number(parts.minute);
  }

  /** After this Eastern minute-of-day, the day-type bubble shows tomorrow. */
  const DAY_BUBBLE_TOMORROW_AFTER_MIN = 16 * 60; // 4:00 PM

  function dayBubbleShowsTomorrow(date = new Date()) {
    return easternMinutesNow(date) >= DAY_BUBBLE_TOMORROW_AFTER_MIN;
  }

  /**
   * Eastern calendar parts for today + dayOffset (calendar days, not 24h wall time).
   * Uses UTC noon on the shifted Y-M-D so DST transitions don't skip/duplicate a date.
   */
  function easternPartsForOffset(dayOffset, date = new Date()) {
    if (dayOffset === 0) return easternParts(date);
    const today = easternParts(date);
    const [y, m, d] = today.isoDate.split("-").map(Number);
    const shifted = new Date(Date.UTC(y, m - 1, d + dayOffset, 12, 0, 0));
    return easternParts(shifted);
  }

  /** Parse "HH:MM" or "H:MM" (24h) to minutes since midnight. */
  function parseTimeToMinutes(value) {
    const m = String(value || "")
      .trim()
      .match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }

  function formatMinutes(totalMin) {
    const h24 = Math.floor(totalMin / 60) % 24;
    const min = totalMin % 60;
    const period = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${h12}:${String(min).padStart(2, "0")} ${period}`;
  }

  /**
   * Earliest bell start after `now` (next period / lunch / block).
   * @param {string} dayType
   * @param {number} now
   * @returns {number | null}
   */
  function nextPeriodStartAfter(dayType, now) {
    const rows = bellByDayType.get(dayType);
    if (!rows?.length) return null;
    const starts = [
      ...new Set(
        rows.filter((r) => r.endMin > r.startMin).map((r) => r.startMin)
      ),
    ]
      .filter((start) => start > now)
      .sort((a, b) => a - b);
    return starts.length ? starts[0] : null;
  }

  /**
   * @param {string} line
   * @param {string} dayType
   * @param {number} now
   */
  function nextChange(dayType, now) {
    const start = nextPeriodStartAfter(dayType, now);
    if (start == null || start <= now) return null;
    const rows = (bellByDayType.get(dayType) || []).filter(
      (row) => row.endMin > row.startMin && row.startMin === start
    );
    const preferred = rows.find((row) => !row.lunchTrack) || rows[0];
    return {
      mins: start - now,
      label: preferred?.label || "Next",
      at: formatMinutes(start),
    };
  }

  function periodStatus(eyebrow, title, times, dayType, now) {
    return {
      kind: "period",
      eyebrow,
      title,
      times,
      next: nextChange(dayType, now),
    };
  }

  function parseCsvTable(text) {
    const lines = text
      .trim()
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        return t && !t.startsWith("#");
      });
    if (lines.length < 2) return [];

    const headers = splitCsvLine(lines[0]).map((h) => h.trim());
    const rows = [];

    for (let i = 1; i < lines.length; i++) {
      const cols = splitCsvLine(lines[i]);
      if (!cols.length || cols.every((c) => !c.trim())) continue;
      const row = {};
      headers.forEach((header, idx) => {
        row[header] = (cols[idx] ?? "").trim();
      });
      rows.push(row);
    }
    return rows;
  }

  function splitCsvLine(line) {
    const cols = [];
    let current = "";
    let inQuotes = false;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '"') {
        if (inQuotes && line[c + 1] === '"') {
          current += '"';
          c++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        cols.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    cols.push(current);
    return cols;
  }

  function loadCalendarRows(text) {
    return parseCsvTable(text)
      .map((r) => ({
        date: toIsoDateKey(r.date || ""),
        dayOfWeek: (r.day_of_week || "").trim(),
        dayType: (r.day_type || "").trim().toLowerCase(),
        notes: (r.notes || "").trim(),
      }))
      .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.dayType);
  }

  function loadTestingRows(text) {
    return parseCsvTable(text)
      .map((r) => ({
        date: toIsoDateKey(r.date || ""),
        category: (r.category || "Testing").trim(),
        title: (r.title || "").trim(),
        details: (r.details || "").trim(),
      }))
      .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.title);
  }

  function groupTestingByDate(rows) {
    /** @type {Map<string, Array<{ date: string, category: string, title: string, details: string }>>} */
    const map = new Map();
    for (const row of rows) {
      const list = map.get(row.date) || [];
      list.push(row);
      map.set(row.date, list);
    }
    return map;
  }

  function shortenText(text, max = 46) {
    const value = String(text || "").trim();
    if (value.length <= max) return value;
    return `${value.slice(0, max - 1).trimEnd()}…`;
  }

  /**
   * Compact academic-testing summary for the home day bubble.
   * @param {Array<{ category: string, title: string }> | undefined} events
   * @returns {{ category: string, text: string } | null}
   */
  function testingSummary(events) {
    if (!events?.length) return null;
    if (events.length === 1) {
      return {
        category: events[0].category,
        text: shortenText(events[0].title),
      };
    }
    const categories = [...new Set(events.map((e) => e.category))];
    if (categories.length === 1) {
      return {
        category: categories[0],
        text: shortenText(`${events[0].title} · +${events.length - 1} more`),
      };
    }
    const shown = categories.slice(0, 3).join(" · ");
    const extra = categories.length > 3 ? ` · +${categories.length - 3}` : "";
    return {
      category: "Testing",
      text: shortenText(`${shown}${extra}`),
    };
  }

  /**
   * @param {ReturnType<typeof describeDay>} info
   * @param {string} isoDate
   */
  function withTesting(info, isoDate) {
    const testingEvents = testingByDate.get(isoDate) || [];
    return {
      ...info,
      isoDate,
      testingEvents,
      testing: testingSummary(testingEvents),
    };
  }

  function loadBellRows(text) {
    /** @type {BellRow[]} */
    const rows = [];
    for (const r of parseCsvTable(text)) {
      const dayType = (r.day_type || "").trim().toLowerCase();
      const startMin = parseTimeToMinutes(r.start_time);
      const endMin = parseTimeToMinutes(r.end_time);
      if (!dayType || startMin == null || endMin == null) continue;
      rows.push({
        dayType,
        block: (r.block || "").trim(),
        period: (r.period || "").trim(),
        label: (r.label || "").trim(),
        startMin,
        endMin,
        lunchTrack: (r.lunch_track || "").trim().toUpperCase(),
        buildings: (r.buildings || "").trim(),
        notes: (r.notes || "").trim(),
      });
    }
    return rows;
  }

  function groupBellByDayType(rows) {
    /** @type {Map<string, BellRow[]>} */
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row.dayType)) map.set(row.dayType, []);
      map.get(row.dayType).push(row);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    }
    return map;
  }

  function isExamNotes(notes) {
    return /exam/i.test(notes || "");
  }

  function describeDay(entry, weekday, whenLabel = "Today") {
    if (!entry) {
      const weekend = weekday === "Saturday" || weekday === "Sunday";
      return {
        whenLabel,
        letter: "—",
        title: "No School",
        detail: weekend ? "Enjoy your weekend" : "Not on the calendar",
        tone: "weekend",
        exam: false,
        dayType: null,
        notes: "",
        status: weekend
          ? "No bell schedule (Weekend)"
          : "No bell schedule today",
      };
    }

    const notes = entry.notes;
    const exam = isExamNotes(notes);

    const base = {
      whenLabel,
      tone: entry.dayType,
      exam,
      dayType: entry.dayType,
      notes,
      status: null,
    };

    switch (entry.dayType) {
      case "white":
        return {
          ...base,
          letter: "A",
          title: exam ? "White Day · Exams" : "White Day",
          detail: exam ? "Exams · Periods 1–4" : "Periods 1–4",
          status: exam
            ? "Exam day · Periods 1–4"
            : "Regular schedule · Periods 1–4",
        };
      case "blue":
        return {
          ...base,
          letter: "B",
          title: exam ? "Blue Day · Exams" : "Blue Day",
          detail: exam ? "Exams · Periods 5–8" : "Periods 5–8",
          status: exam
            ? "Exam day · Periods 5–8"
            : "Regular schedule · Periods 5–8",
        };
      case "erd":
        return {
          ...base,
          letter: "ER",
          title: exam ? "Early Release · Exams" : "Early Release",
          detail: notes || "Early Release Day · 12:50 dismissal",
          status: notes || "Early release schedule",
        };
      case "psd":
        return {
          ...base,
          letter: "PSD",
          title: "Professional Study Day",
          detail: notes || "Professional Study Day · 11:50 release",
          status: notes || "Professional study schedule",
        };
      case "planning":
        return {
          ...base,
          letter: "Plan",
          title: "Teacher Planning",
          detail: notes || "Teacher planning day · No student classes",
          status: "No bell schedule (Planning Day)",
        };
      case "closed":
        return {
          ...base,
          letter: "—",
          title: "School Closed",
          detail: notes || "No classes today",
          status: "No bell schedule (Closed)",
        };
      default: {
        const label = entry.dayType
          .split(/[\s_-]+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
        return {
          ...base,
          letter: label.slice(0, 3).toUpperCase(),
          title: label,
          detail: notes || label,
          status: notes || label,
        };
      }
    }
  }

  /**
   * @typedef {{
   *   kind: "lunch" | "class",
   *   label: string,
   *   startMin: number,
   *   endMin: number,
   *   times: string,
   *   active: boolean
   * }} LunchPhaseRow
   *
   * @typedef {{
   *   track: string,
   *   buildings: string,
   *   order: "lunch-first" | "class-first",
   *   lunch: LunchPhaseRow | null,
   *   classPhase: LunchPhaseRow | null,
   *   activePhase: "lunch" | "class" | null
   * }} LunchGroupStatus
   */

  /**
   * One Lunch A / Lunch B group for Block 3 — full lunch + class windows.
   * A: lunch then class · B: class then lunch (matches official schedule).
   * @param {string} track
   * @param {BellRow[]} trackRows
   * @param {number} now
   * @param {string} midPeriod
   * @returns {LunchGroupStatus}
   */
  function lunchTrackGroup(track, trackRows, now, midPeriod) {
    const buildings =
      (trackRows[0]?.buildings || "").trim() || `Buildings · Lunch ${track}`;
    const lunchRow = trackRows.find((r) => r.period === "lunch");
    const classRow = trackRows.find((r) => r.period !== "lunch");
    const order = track === "B" ? "class-first" : "lunch-first";

    /** @param {"lunch"|"class"} kind @param {BellRow|undefined} row @param {string} label */
    function phaseFrom(kind, row, label) {
      if (!row) return null;
      return {
        kind,
        label,
        startMin: row.startMin,
        endMin: row.endMin,
        times: `${formatMinutes(row.startMin)} – ${formatMinutes(row.endMin)}`,
        active: now >= row.startMin && now < row.endMin,
      };
    }

    const lunch = phaseFrom("lunch", lunchRow, `Lunch ${track}`);
    const classPhase = phaseFrom("class", classRow, midPeriod);
    const activePhase = lunch?.active
      ? "lunch"
      : classPhase?.active
        ? "class"
        : null;

    return {
      track,
      buildings,
      order,
      lunch,
      classPhase,
      activePhase,
    };
  }

  /**
   * Live status for instructional days from bell CSV (white/blue/erd/psd).
   * White/blue Block 3 returns two building groups (Lunch A / Lunch B).
   * @returns {string | { kind: "lunch-groups", prefix: string, groups: LunchGroupStatus[] } | null}
   */
  function bellStatusForDay(dayType, exam) {
    const rows = bellByDayType.get(dayType);
    if (!rows || !rows.length) return null;

    const now = easternMinutesNow();

    // Instant markers (e.g. Buses Depart) use start === end; exclude from windows.
    const timedRows = rows.filter((r) => r.endMin > r.startMin);
    if (!timedRows.length) return null;

    const uniqueBlocks = [...new Set(timedRows.map((r) => r.block))];
    const firstStarts = Math.min(...timedRows.map((r) => r.startMin));
    const lastEnds = Math.max(...timedRows.map((r) => r.endMin));

    if (now < firstStarts) {
      const first = timedRows.find((r) => r.startMin === firstStarts);
      return periodStatus(
        exam ? "Exam · before school" : "Before school",
        first?.label || "First bell",
        `starts ${formatMinutes(firstStarts)}`,
        dayType,
        now
      );
    }

    if (now >= lastEnds) {
      return periodStatus(
        exam ? "Exam" : "Done",
        "Day ended",
        formatMinutes(lastEnds),
        dayType,
        now
      );
    }

    // Prefer non-lunch-track single rows (blocks 1–4, grab & go, etc.).
    const activeSimple = timedRows.filter(
      (r) => !r.lunchTrack && now >= r.startMin && now < r.endMin
    );
    if (activeSimple.length === 1) {
      const r = activeSimple[0];
      return periodStatus(
        exam ? "Exam · now" : "Now",
        r.label,
        r.endMin === r.startMin
          ? formatMinutes(r.startMin)
          : `ends ${formatMinutes(r.endMin)}`,
        dayType,
        now
      );
    }

    // Block 3 / lunch window: two clear building groups (A then B).
    const lunchRows = timedRows.filter((r) => r.lunchTrack);
    if (lunchRows.length) {
      const lunchWindowStart = Math.min(...lunchRows.map((r) => r.startMin));
      const lunchWindowEnd = Math.max(...lunchRows.map((r) => r.endMin));
      if (now >= lunchWindowStart && now < lunchWindowEnd) {
        const midPeriod = dayType === "blue" ? "Period 7" : "Period 3";
        const trackA = lunchRows.filter((r) => r.lunchTrack === "A");
        const trackB = lunchRows.filter((r) => r.lunchTrack === "B");
        return {
          kind: "lunch-groups",
          prefix: exam ? "Exam" : "",
          next: nextChange(dayType, now),
          groups: [
            lunchTrackGroup("A", trackA, now, midPeriod),
            lunchTrackGroup("B", trackB, now, midPeriod),
          ],
        };
      }
    }

    // Passing periods between blocks.
    for (let i = 0; i < uniqueBlocks.length - 1; i++) {
      const blockA = uniqueBlocks[i];
      const blockB = uniqueBlocks[i + 1];
      const endA = Math.max(
        ...timedRows.filter((r) => r.block === blockA).map((r) => r.endMin)
      );
      const startB = Math.min(
        ...timedRows.filter((r) => r.block === blockB).map((r) => r.startMin)
      );
      if (now >= endA && now < startB) {
        const next =
          timedRows.find((r) => r.block === blockB && !r.lunchTrack) ||
          timedRows.find((r) => r.block === blockB);
        return periodStatus(
          exam ? "Exam · passing" : "Passing",
          next?.label || "Next",
          `at ${formatMinutes(startB)}`,
          dayType,
          now
        );
      }
    }

    // Fallback: first row that covers now (any track).
    const any = timedRows.find((r) => now >= r.startMin && now < r.endMin);
    if (any) {
      return periodStatus(
        exam ? "Exam · now" : "Now",
        any.label,
        `ends ${formatMinutes(any.endMin)}`,
        dayType,
        now
      );
    }

    const examBit = exam ? "Exam · " : "";
    if (dayType === "erd") return `${examBit}Early release schedule`;
    if (dayType === "psd") return `${examBit}Professional study schedule`;
    return `${examBit}Regular schedule · ${dayType === "blue" ? "Periods 5–8" : "Periods 1–4"}`;
  }

  /** @returns {string | { kind: "lunch-groups", prefix: string, groups: LunchGroupStatus[] }} */
  function resolveStatusText(info) {
    if (!info) return "No bell schedule";

    if (
      info.dayType === "white" ||
      info.dayType === "blue" ||
      info.dayType === "erd" ||
      info.dayType === "psd"
    ) {
      const live = bellStatusForDay(info.dayType, info.exam);
      if (live) return live;
      if (info.dayType === "erd" || info.dayType === "psd") {
        if (info.notes) return info.notes;
        return info.status || "Special schedule";
      }
    }

    return info.status || "No bell schedule";
  }

  /**
   * @param {LunchPhaseRow} phase
   * @param {string} [buildings]
   */
  function lunchPhaseMarkup(phase, buildings) {
    const activeClass = phase.active ? "is-active" : "";
    const kindClass = phase.kind === "lunch" ? "is-lunch" : "is-class";
    const buildingsBit =
      phase.kind === "lunch" && buildings
        ? `<span class="lunch-phase-buildings">${escapeHtml(buildings)}</span>`
        : "";

    return `<div class="lunch-phase ${kindClass} ${activeClass}">
      <div class="lunch-phase-main">
        <span class="lunch-phase-label">${escapeHtml(phase.label)}</span>
        <span class="lunch-phase-times">${escapeHtml(phase.times)}</span>
      </div>
      ${buildingsBit}
    </div>`;
  }

  function bellFactRow(label, time, state, note) {
    const noteHtml = note
      ? `<span class="fact-note">${escapeHtml(note)}</span>`
      : "";
    return `<div class="fact-row${state}">
      <span class="fact-main">
        <span class="fact-label">${escapeHtml(label)}</span>
        ${noteHtml}
      </span>
      <span class="fact-time">${escapeHtml(time)}</span>
    </div>`;
  }

  function bellDaySchedule(dayType, now) {
    const rows = (bellByDayType.get(dayType) || []).filter((row) => row.endMin > row.startMin);
    if (!rows.length) return { html: "", spoken: "" };

    const midPeriod = dayType === "blue" ? "Period 7" : dayType === "white" ? "Period 3" : "";
    /** @type {{ start: number, end: number, label: string, time: string, note: string, active: boolean }[]} */
    const entries = [];

    rows
      .filter((row) => !row.lunchTrack)
      .forEach((row) => {
        entries.push({
          start: row.startMin,
          end: row.endMin,
          label: row.label,
          time: `${compactClock(row.startMin)}–${compactClock(row.endMin)}`,
          note: "",
          active: now >= row.startMin && now < row.endMin,
        });
      });

    ["A", "B"].forEach((track) => {
      const trackRows = rows.filter((row) => row.lunchTrack === track);
      if (!trackRows.length) return;
      const group = lunchTrackGroup(track, trackRows, now, midPeriod || `Lunch ${track}`);
      const shown =
        (group.activePhase === "class" ? group.classPhase : group.activePhase === "lunch" ? group.lunch : null) ||
        group.lunch ||
        group.classPhase;
      if (!shown) return;
      const buildings = String(group.buildings || "").trim();
      const phaseNote = shown.kind === "class" ? shown.label : "";
      entries.push({
        start: shown.startMin,
        end: shown.endMin,
        label: `Lunch ${track}`,
        time: `${compactClock(shown.startMin)}–${compactClock(shown.endMin)}`,
        note: [phaseNote, buildings].filter(Boolean).join(" · "),
        active: Boolean(shown.active),
      });
    });

    entries.sort((a, b) => a.start - b.start || a.label.localeCompare(b.label));
    const next = entries.find((entry) => entry.start > now);
    const html = `<div class="bubble-facts">${entries
      .map((entry) => {
        const past = entry.end <= now;
        const isNext = !entry.active && next && entry.start === next.start && entry.label === next.label;
        const state = entry.active ? " is-active" : isNext ? " is-next" : past ? " is-off" : "";
        return bellFactRow(entry.label, entry.time, state, entry.note);
      })
      .join("")}</div>`;
    const spoken = entries
      .map((entry) => `${entry.label} ${entry.time}${entry.note ? `, ${entry.note}` : ""}`)
      .join(". ");
    return { html, spoken };
  }

  function renderDayBubble(info) {
    if (!dayBubble) return;

    dayBubble.dataset.tone = info.tone;
    if (info.exam) dayBubble.dataset.exam = "true";
    else delete dayBubble.dataset.exam;
    if (info.testing) dayBubble.dataset.testing = "true";
    else delete dayBubble.dataset.testing;

    const testingMarkup = info.testing
      ? `<span class="bubble-testing">
          <span class="bubble-testing-cat">${escapeHtml(info.testing.category)}</span>
          <span class="bubble-testing-text">${escapeHtml(info.testing.text)}</span>
        </span>`
      : "";

    const openLabel = info.testing ? "Open testing calendar" : "Open calendar";

    dayBubble.innerHTML = `
      <p class="bubble-eyebrow">${escapeHtml(info.whenLabel)}</p>
      <p class="bubble-letter" aria-hidden="true">${escapeHtml(info.letter)}</p>
      <p class="bubble-title">${escapeHtml(info.title)}</p>
      <p class="bubble-detail">${escapeHtml(info.detail)}</p>
      ${testingMarkup}
      <span class="bubble-open-hint">
        <span class="bubble-open-label">${escapeHtml(openLabel)}</span>
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M9 6l6 6-6 6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
    `;

    const iso = info.isoDate || "";
    if (info.testing && iso) {
      dayBubble.href = `pages/calendar.html?mode=academic&date=${encodeURIComponent(iso)}`;
    } else if (iso) {
      dayBubble.href = `pages/calendar.html?date=${encodeURIComponent(iso)}`;
    } else {
      dayBubble.href = "pages/calendar.html";
    }

    const testingAria = info.testing
      ? ` Testing: ${info.testing.category} — ${info.testing.text}.`
      : "";
    dayBubble.setAttribute(
      "aria-label",
      `${info.whenLabel}: ${info.title}. ${info.detail}.${testingAria} Open school calendar`
    );
  }

  function renderClockBubble(parts) {
    if (!clockBubble) return;

    const greeting = greetingForHour();

    clockBubble.innerHTML = `
      <p class="bubble-eyebrow">${escapeHtml(greeting)}</p>
      <p class="clock-time">
        <span class="clock-hm">${escapeHtml(parts.hour)}:${escapeHtml(parts.minute)}</span><span class="clock-sec">:${escapeHtml(parts.second)}</span>
        <span class="clock-ampm">${escapeHtml(parts.dayPeriod)}</span>
      </p>
      <p class="bubble-title clock-date">${escapeHtml(parts.weekday)}</p>
      <p class="bubble-detail">${escapeHtml(parts.monthLong)} ${escapeHtml(parts.dayNum)}, ${escapeHtml(parts.year)} · ${escapeHtml(parts.timeZoneName)}</p>
    `;
    clockBubble.setAttribute(
      "aria-label",
      `${greeting}. ${parts.hour}:${parts.minute} ${parts.dayPeriod}, ${parts.weekday}, ${parts.monthLong} ${parts.dayNum}, ${parts.year}, ${parts.timeZoneName}`
    );
  }

  function greetingForHour() {
    if (eggGreeting) return eggGreeting;

    const parts = easternParts();
    const hour24 = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: TZ,
        hour: "numeric",
        hour12: false,
      }).format(new Date())
    );
    const minute = Number(parts.minute);
    const hm = `${String(hour24 % 24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

    if (hm === "11:11") return "Make a wish";
    if (hm === "03:33" || hm === "15:33") return "Lucky 3:33";

    const nowMin = hour24 * 60 + minute;
    if (nowMin === 10 * 60 + 51) return "Lunch is sacred";
    if (nowMin === 12 * 60 + 30) return "Lunch B crew, assemble";

    if (hour24 < 12) return "Good morning";
    if (hour24 < 17) return "Good afternoon";
    return "Good evening";
  }

  function setEggGreeting(text, ms = 8000) {
    eggGreeting = text;
    window.clearTimeout(eggGreetingTimer);
    eggGreetingTimer = window.setTimeout(() => {
      eggGreeting = null;
      renderClockBubble(easternParts());
    }, ms);
    renderClockBubble(easternParts());
  }

  function showEggToast(message) {
    let toast = document.getElementById("egg-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "egg-toast";
      toast.className = "egg-toast";
      toast.setAttribute("role", "status");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.remove("is-show");
    void toast.offsetWidth;
    toast.classList.add("is-show");
    window.clearTimeout(showEggToast._timer);
    showEggToast._timer = window.setTimeout(() => {
      toast.classList.remove("is-show");
    }, 2800);
  }

  function burstConfetti() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const layer = document.createElement("div");
    layer.className = "egg-confetti";
    layer.setAttribute("aria-hidden", "true");
    const colors = ["#002366", "#0056b3", "#e85d04", "#22c55e", "#fbbf24", "#fff"];
    for (let i = 0; i < 28; i++) {
      const bit = document.createElement("i");
      bit.style.left = `${Math.random() * 100}%`;
      bit.style.background = colors[i % colors.length];
      bit.style.animationDelay = `${Math.random() * 0.25}s`;
      bit.style.animationDuration = `${1.05 + Math.random() * 0.55}s`;
      layer.appendChild(bit);
    }
    document.body.appendChild(layer);
    window.setTimeout(() => layer.remove(), 1700);
  }

  function easternMonth(date = new Date()) {
    return Number(
      new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "numeric" }).format(date)
    );
  }

  function isAutumnSeason(date = new Date()) {
    const month = easternMonth(date);
    return month >= 9 && month <= 11;
  }

  function isOctoberSpookySeason(date = new Date()) {
    const month = easternMonth(date);
    return month === 9 || month === 10;
  }

  function easternDay(date = new Date()) {
    return Number(
      new Intl.DateTimeFormat("en-US", { timeZone: TZ, day: "numeric" }).format(date)
    );
  }

  function isChristmasSeason(date = new Date()) {
    const month = easternMonth(date);
    if (month === 12) return true;
    if (month === 1) return easternDay(date) <= 5;
    return false;
  }

  function appendFallParticle(layer, kind, index) {
    const left = `${(index * 6.3 + (index % 3) * 11) % 100}%`;
    const delay = `${-(index * 1.7)}s`;
    const duration = `${16 + (index % 5) * 2.5}s`;
    const drift = `${-36 + (index % 7) * 12}px`;
    const size = `${0.55 + (index % 4) * 0.18}rem`;

    if (kind === "leaf") {
      const colors = ["#c2410c", "#ea580c", "#d97706", "#b45309", "#92400e", "#9a3412", "#f59e0b"];
      const leaf = document.createElement("span");
      leaf.className = "fall-leaf";
      leaf.style.setProperty("--leaf-left", left);
      leaf.style.setProperty("--leaf-delay", delay);
      leaf.style.setProperty("--leaf-duration", duration);
      leaf.style.setProperty("--leaf-size", size);
      leaf.style.setProperty("--leaf-drift", drift);
      leaf.style.setProperty("--leaf-color", colors[index % colors.length]);
      leaf.style.setProperty("--leaf-spin", `${200 + (index % 6) * 55}deg`);
      layer.appendChild(leaf);
      return;
    }

    if (kind === "ghost") {
      const ghost = document.createElement("span");
      ghost.className = "fall-ghost";
      ghost.style.setProperty("--leaf-left", left);
      ghost.style.setProperty("--leaf-delay", delay);
      ghost.style.setProperty("--leaf-duration", `${20 + (index % 4) * 3}s`);
      ghost.style.setProperty("--spook-size", `${0.95 + (index % 3) * 0.22}rem`);
      ghost.style.setProperty("--leaf-drift", drift);
      ghost.innerHTML = '<span class="fall-ghost-body"></span><span class="fall-ghost-tail"></span>';
      layer.appendChild(ghost);
      return;
    }

    const pumpkin = document.createElement("span");
    pumpkin.className = "fall-pumpkin";
    pumpkin.style.setProperty("--leaf-left", left);
    pumpkin.style.setProperty("--leaf-delay", delay);
    pumpkin.style.setProperty("--leaf-duration", duration);
    pumpkin.style.setProperty("--spook-size", `${0.85 + (index % 3) * 0.2}rem`);
    pumpkin.style.setProperty("--leaf-drift", drift);
    pumpkin.innerHTML =
      '<span class="fall-pumpkin-stem"></span><span class="fall-pumpkin-rind"></span>';
    layer.appendChild(pumpkin);
  }

  const GHOST_JOKES = [
    { setup: "Why don't ghosts use the Help Hub?", punch: "They hit Control-Alt-Delete... then vanish." },
    { setup: "What's a ghost's favorite day at FLHS?", punch: "Boo Day. Periods 5 through 8, obviously." },
    { setup: "Why did the skeleton skip first period?", punch: "No body to go with." },
    { setup: "How do ghosts send IT tickets?", punch: "They fill out a boo-form." },
    { setup: "Why was the pumpkin in the Media Center?", punch: "Looking for a good gourd-read." },
    { setup: "What do you call a Flying L in a sheet?", punch: "A spirit-week overachiever." },
    { setup: "Why did the laptop go to the pumpkin patch?", punch: "It needed more bytes." },
    { setup: "What's a vampire's least favorite bell?", punch: "The one that says go outside." },
    { setup: "Knock knock.", punch: "Who's there? Boo. Boo who? Don't cry — the Help Hub still works." },
    { setup: "Why don't witches take the activity bus?", punch: "They already have a ride." },
    { setup: "What's a mummy's favorite class?", punch: "World History. Already wrapped up in it." },
    { setup: "Why was the ghost bad at Canvas?", punch: "Every module was due... nevermore." },
    { setup: "What did the ghost tell the printer?", punch: "You look a little pale. Need toner?" },
    { setup: "Why don't skeletons fight in the hallway?", punch: "They don't have the guts." },
    { setup: "What's a ghost's favorite shortcut?", punch: "Student IT Ticket. Love a good boo-g report." },
    { setup: "Why did the calculator hide?", punch: "Too many problems." },
    { setup: "How do Flying L's stay spooky?", punch: "Extra spirit. And a charged laptop." },
    { setup: "What do polite ghosts say at check-in?", punch: "Please, and thank boo." },
    { setup: "Why did the scarecrow ace the quiz?", punch: "Outstanding in its field." },
    { setup: "Why did the ghost fail the bell schedule?", punch: "Kept floating through class." },
    { setup: "What's a ghost's favorite lunch?", punch: "Whatever's on the other side of the line." },
    { setup: "Why don't ghosts play hide and seek in Building 7?", punch: "They're too easy to see through." },
    { setup: "What do you call a teacher's ghost on White Day?", punch: "A sub with zero attendance issues." },
    { setup: "Why was the Wi-Fi afraid of October?", punch: "Too many dead zones." },
  ];

  const XMAS_JOKES = [
    { setup: "Why did the laptop wear a scarf?", punch: "Too many cold starts." },
    { setup: "What's a Flying L's favorite holiday song?", punch: "Jingle bells... and the late bell." },
    { setup: "Why was the printer so festive?", punch: "It was loaded with red and green toner." },
    { setup: "What do you call Santa at FLHS?", punch: "The original overnight delivery guy." },
    { setup: "Why did the snowman go to the Media Center?", punch: "He heard they had cool books." },
    { setup: "What's on a student's Christmas list?", punch: "A charged Chromebook and no pop quizzes." },
    { setup: "Knock knock.", punch: "Who's there? Yule. Yule who? Yule love this Help Hub." },
    { setup: "Why don't elves use the activity bus?", punch: "The reindeer already carpool." },
    { setup: "What did one ornament say to the other?", punch: "Hang in there — period 8 is almost over." },
    { setup: "Why was Blue Day so merry?", punch: "Periods 5 through 8 came with cocoa energy." },
    { setup: "How does Santa check Canvas?", punch: "He looks at the naughty and nice modules." },
    { setup: "Why did the IT ticket wear a bow?", punch: "It wanted to get wrapped up quickly." },
    { setup: "What's a teacher's favorite Christmas miracle?", punch: "Every student submitted on time." },
    { setup: "Why did the Christmas tree come to school?", punch: "It heard FLHS was outstanding in its field." },
    { setup: "What do polite snowmen say?", punch: "Ice to meet you · please and thank snow." },
    { setup: "Why was the Wi-Fi jolly?", punch: "Strong signal. Zero dead zones. Pure holiday magic." },
    { setup: "What's the Help Hub serving this month?", punch: "Hot tips, cool tools, and zero coal." },
    { setup: "Why did the bell schedule smile?", punch: "Early release dreams and winter break vibes." },
    { setup: "What do you call a laptop under the tree?", punch: "A present that still needs to be checked out." },
    { setup: "How do Flying L's decorate?", punch: "With school spirit, string lights, and backup chargers." },
  ];

  const SNOWMAN_SVG = `<svg class="joke-ghost-svg" viewBox="0 0 48 56" fill="none" aria-hidden="true">
    <circle cx="24" cy="40" r="12.5" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <circle cx="24" cy="22" r="8.5" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <rect x="14" y="11" width="20" height="5" rx="1.5" fill="#111827"/>
    <rect x="18" y="4" width="12" height="8" rx="2" fill="#111827"/>
    <circle cx="21" cy="21" r="1.35" fill="#0f172a"/>
    <circle cx="27" cy="21" r="1.35" fill="#0f172a"/>
    <path d="M24 23.2 29.5 24.8 24 26.2Z" fill="#ea580c"/>
    <path d="M20.5 28.2c2.2 1.6 4.8 1.6 7 0" stroke="#0f172a" stroke-width="1.3" stroke-linecap="round"/>
    <circle cx="24" cy="36.5" r="1.3" fill="#b91c1c"/>
    <circle cx="24" cy="41" r="1.3" fill="#15803d"/>
    <circle cx="24" cy="45.5" r="1.3" fill="#b91c1c"/>
    <path d="M11 38c4-1 7 1 8 4" stroke="#b91c1c" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M37 38c-4-1-7 1-8 4" stroke="#b91c1c" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`;

  function shuffleGhostJokes(list) {
    const next = list.slice();
    for (let i = next.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const hold = next[i];
      next[i] = next[j];
      next[j] = hold;
    }
    return next;
  }

  function appendSnowParticle(layer, index) {
    const flake = document.createElement("span");
    const isStar = index % 7 === 0;
    flake.className = isStar ? "snowflake is-star" : "snowflake";
    flake.style.setProperty("--leaf-left", `${(index * 5.7 + (index % 4) * 9) % 100}%`);
    flake.style.setProperty("--leaf-delay", `${-(index * 1.15)}s`);
    flake.style.setProperty("--leaf-duration", `${14 + (index % 6) * 2.4}s`);
    flake.style.setProperty("--leaf-drift", `${-48 + (index % 9) * 12}px`);
    flake.style.setProperty("--snow-size", `${0.28 + (index % 5) * 0.12}rem`);
    layer.appendChild(flake);
  }

  function initJokeGhost() {
    const root = document.getElementById("joke-ghost");
    const btn = document.getElementById("joke-ghost-btn");
    const speech = document.getElementById("joke-ghost-speech");
    const setupEl = document.getElementById("joke-ghost-setup");
    const punchEl = document.getElementById("joke-ghost-punch");
    const kicker = speech?.querySelector(".joke-ghost-kicker");
    if (!root || !btn || !speech || !setupEl || !punchEl) return;

    const xmas = isChristmasSeason();
    const spooky = isOctoberSpookySeason();
    if (!xmas && !spooky) {
      root.hidden = true;
      return;
    }

    const jokes = xmas ? XMAS_JOKES : GHOST_JOKES;
    const jokeLabel = xmas ? "Snowman joke" : "Ghost joke";
    if (kicker) kicker.textContent = jokeLabel;
    if (xmas) {
      const svg = btn.querySelector(".joke-ghost-svg");
      if (svg) svg.outerHTML = SNOWMAN_SVG;
      btn.setAttribute("aria-label", "Tap the floating snowman for a joke");
      const hint = btn.querySelector(".joke-ghost-hint");
      if (hint) hint.textContent = "tap me";
    }

    root.hidden = false;
    let deck = shuffleGhostJokes(jokes);
    let cursor = 0;
    let punchTimer = 0;
    let hideTimer = 0;

    const updateSide = () => {
      const mover = root.querySelector(".joke-ghost-mover");
      const stage = root.closest(".board-stage");
      if (!mover || !stage) return;
      const ghostBox = mover.getBoundingClientRect();
      const stageBox = stage.getBoundingClientRect();
      const mid = ghostBox.left + ghostBox.width / 2;
      const center = stageBox.left + stageBox.width / 2;
      root.dataset.side = mid < center ? "left" : "right";
    };

    const hideSpeech = () => {
      window.clearTimeout(punchTimer);
      window.clearTimeout(hideTimer);
      speech.classList.remove("is-open");
      punchEl.classList.remove("is-in");
      speech.hidden = true;
      root.classList.remove("is-telling");
      btn.setAttribute("aria-expanded", "false");
    };

    const tellJoke = () => {
      if (cursor >= deck.length) {
        deck = shuffleGhostJokes(jokes);
        cursor = 0;
      }
      const joke = deck[cursor];
      cursor += 1;
      window.clearTimeout(punchTimer);
      window.clearTimeout(hideTimer);
      root.classList.remove("is-hinting");
      root.classList.add("is-telling");
      updateSide();
      setupEl.textContent = joke.setup;
      punchEl.textContent = joke.punch;
      punchEl.classList.remove("is-in");
      speech.hidden = false;
      void speech.offsetWidth;
      speech.classList.add("is-open");
      btn.setAttribute("aria-expanded", "true");
      btn.setAttribute("aria-label", `${jokeLabel}: ${joke.setup} ${joke.punch}`);
      const punchDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : 720;
      punchTimer = window.setTimeout(() => {
        punchEl.classList.add("is-in");
      }, punchDelay);
      hideTimer = window.setTimeout(hideSpeech, 8200);
    };

    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      tellJoke();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !speech.hidden) hideSpeech();
    });

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      window.setTimeout(() => {
        if (speech.hidden) root.classList.add("is-hinting");
      }, 1400);
      window.setTimeout(() => root.classList.remove("is-hinting"), 6400);
    }
    window.setTimeout(updateSide, 80);
  }

  function initChristmasTheme() {
    const page = document.getElementById("home-page");
    if (!page || !isChristmasSeason()) return;
    page.classList.add("season-christmas");
    document.body.classList.add("season-christmas");
    const themeMeta = document.getElementById("theme-color-meta");
    if (themeMeta) themeMeta.setAttribute("content", "#14532d");
    const deco = document.getElementById("christmas-deco");
    if (deco) deco.hidden = false;
    const lights = document.getElementById("board-lights");
    if (lights) lights.hidden = false;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const layer = document.getElementById("fall-leaves");
    if (!layer || layer.childElementCount > 0) return;
    for (let i = 0; i < 26; i += 1) appendSnowParticle(layer, i);
  }

  function initAutumnTheme() {
    const page = document.getElementById("home-page");
    if (!page || !isAutumnSeason() || isChristmasSeason()) return;
    const spooky = isOctoberSpookySeason();
    page.classList.add("season-autumn");
    document.body.classList.add("season-autumn");
    if (spooky) {
      page.classList.add("season-october");
      document.body.classList.add("season-october");
    }
    const themeMeta = document.getElementById("theme-color-meta");
    if (themeMeta) {
      themeMeta.setAttribute("content", spooky ? "#5c3d6e" : "#c9956a");
    }
    const deco = document.getElementById("october-deco");
    if (deco) deco.hidden = !spooky;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const layer = document.getElementById("fall-leaves");
    if (!layer || layer.childElementCount > 0) return;

    if (spooky) {
      for (let i = 0; i < 8; i += 1) appendFallParticle(layer, "leaf", i);
      for (let i = 0; i < 5; i += 1) appendFallParticle(layer, "ghost", i + 8);
      for (let i = 0; i < 5; i += 1) appendFallParticle(layer, "pumpkin", i + 13);
      return;
    }

    for (let i = 0; i < 16; i += 1) appendFallParticle(layer, "leaf", i);
  }

  function seasonalBrandSub(isoDate, entry) {
    const sub = document.getElementById("brand-sub");
    if (!sub) return;
    const defaultSub = isChristmasSeason()
      ? "Fort Lauderdale High · merry season · Help Hub still works"
      : isOctoberSpookySeason()
        ? "Fort Lauderdale High · spooky season · Help Hub still works"
        : isAutumnSeason()
          ? "Fort Lauderdale High · autumn on campus · Flying L season"
          : "Fort Lauderdale High · your one-stop tech shop";
    const notes = String(entry?.notes || "").toLowerCase();
    let line = null;
    if (notes.includes("thanksgiving")) {
      line = "Thanksgiving break · go eat something good";
    } else if (notes.includes("winter break")) {
      line = "Winter break mode · printers can wait";
    } else if (notes.includes("spring break")) {
      line = "Spring break · touch grass, then check Canvas";
    } else if (notes.includes("new year")) {
      line = "New year · new tickets · same Flying L";
    } else if (
      notes.includes("labor day") ||
      notes.includes("veterans") ||
      notes.includes("mlk") ||
      notes.includes("presidents") ||
      notes.includes("memorial")
    ) {
      line = "Holiday mode · Help Hub still on duty";
    } else if (notes.includes("first day of school")) {
      line = "Welcome back Flying L · let's go";
    } else if (notes.includes("quarter last day")) {
      line = "Quarter winds down · save your work twice";
    }
    sub.textContent = line || defaultSub;
  }

  function maybeClockEggToast(parts) {
    const hour24 = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: TZ,
        hour: "numeric",
        hour12: false,
      }).format(new Date())
    ) % 24;
    const minute = Number(parts.minute);
    const key = `${parts.isoDate}-${hour24}:${minute}`;
    if (key === lastClockEggKey) return;
    const hm = `${String(hour24).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    let msg = null;
    if (hm === "11:11") msg = "11:11 · make a wish (then restart your laptop)";
    else if (hm === "15:33" || hm === "03:33") msg = "3:33 · lucky minute for the Flying L";
    else if (hm === "10:51") msg = "Lunch A is sacred · protect it";
    else if (hm === "12:30") msg = "Lunch B time · hydrate and go";
    if (!msg) return;
    lastClockEggKey = key;
    showEggToast(msg);
  }

  function wireEasterEggs() {
    const logo = document.querySelector(".brand .logo");
    let logoTaps = 0;
    let logoTimer = 0;
    logo?.addEventListener("click", () => {
      logoTaps += 1;
      window.clearTimeout(logoTimer);
      logoTimer = window.setTimeout(() => {
        logoTaps = 0;
      }, 1600);
      if (logoTaps < 5) return;
      logoTaps = 0;
      logo.classList.remove("is-spinning");
      void logo.offsetWidth;
      logo.classList.add("is-spinning");
      window.setTimeout(() => logo.classList.remove("is-spinning"), 900);
      showEggToast("FLHSHelp online · RJ approved ✓");
      burstConfetti();
    });

    let typed = "";
    let typedTimer = 0;
    document.addEventListener("keydown", (event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.closest("input, textarea, select, [contenteditable='true']") ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key;
      if (!/^[a-zA-Z]$/.test(key)) return;
      typed = (typed + key.toLowerCase()).slice(-12);
      window.clearTimeout(typedTimer);
      typedTimer = window.setTimeout(() => {
        typed = "";
      }, 2200);
      let unlocked = null;
      if (typed.endsWith("flyingl")) unlocked = "flyingl";
      else if (typed.endsWith("rj")) unlocked = "rj";
      if (!unlocked) return;
      typed = "";
      setEggGreeting("IT Specialist mode unlocked", 9000);
      burstConfetti();
      showEggToast(
        unlocked === "rj"
          ? "rj · you found the boss key"
          : "flyingl · Leading the Launch"
      );
    });

    dayBubble?.addEventListener("click", (event) => {
      const letter = event.target?.closest?.(".bubble-letter");
      if (!letter || !dayBubble.contains(letter)) return;
      event.preventDefault();
      event.stopPropagation();
      const taps = Number(letter.dataset.eggTaps || "0") + 1;
      letter.dataset.eggTaps = String(taps);
      window.clearTimeout(Number(letter.dataset.eggTimer || 0));
      letter.dataset.eggTimer = String(
        window.setTimeout(() => {
          letter.dataset.eggTaps = "0";
        }, 700)
      );
      if (taps < 3) return;
      letter.dataset.eggTaps = "0";
      letter.classList.remove("is-winking");
      void letter.offsetWidth;
      letter.classList.add("is-winking");
      const tone = dayBubble.dataset.tone || "";
      const wink =
        tone === "blue"
          ? "Blue Day vibes · periods 5–8 energy"
          : tone === "white"
            ? "White Day energy · periods 1–4 go"
            : tone === "erd"
              ? "Early release? Say less."
              : "Calendar flex unlocked";
      dayBubble.querySelector(".day-wink-line")?.remove();
      const line = document.createElement("p");
      line.className = "day-wink-line";
      line.textContent = wink;
      letter.insertAdjacentElement("afterend", line);
      window.setTimeout(() => line.remove(), 2300);
    });

    const credit = document.querySelector(".footer-credit");
    let rjTaps = 0;
    let rjTimer = 0;
    credit?.addEventListener("click", (event) => {
      event.preventDefault();
      rjTaps += 1;
      window.clearTimeout(rjTimer);
      if (rjTaps >= 3) {
        rjTaps = 0;
        credit.classList.add("is-winking");
        showEggToast("You found RJ · welcome to the lab");
        burstConfetti();
        window.setTimeout(() => {
          credit.classList.remove("is-winking");
          location.href = credit.href;
        }, 900);
        return;
      }
      rjTimer = window.setTimeout(() => {
        const shouldGo = rjTaps > 0;
        rjTaps = 0;
        if (shouldGo) location.href = credit.href;
      }, 480);
    });
  }

  function paintBellCountdown(next, fallbackTitle) {
    if (next && next.mins > 0) {
      if (bellCountNum) bellCountNum.textContent = String(next.mins);
      if (bellCountUnit) bellCountUnit.hidden = false;
      if (bellNext) bellNext.textContent = `until ${next.label} · ${next.at}`;
      return `${next.mins} minutes until ${next.label}`;
    }
    if (bellCountNum) bellCountNum.textContent = fallbackTitle || "Now";
    if (bellCountUnit) bellCountUnit.hidden = true;
    return "";
  }

  /**
   * @param {string | { kind: string, prefix?: string, title?: string, times?: string, eyebrow?: string, next?: { mins: number, label: string, at: string } | null, groups?: LunchGroupStatus[] }} text
   */
  function renderStatus(text) {
    if (!bellBubble) return;
    const isLunchGroups =
      text &&
      typeof text === "object" &&
      text.kind === "lunch-groups" &&
      Array.isArray(text.groups);
    const isPeriod = text && typeof text === "object" && text.kind === "period";

    let spoken = "";

    if (isLunchGroups) {
      if (bellEyebrow) bellEyebrow.textContent = text.prefix ? `${text.prefix} · Lunch` : "Lunch";
      const until = paintBellCountdown(text.next, "Lunch");
      if (!text.next && bellNext) bellNext.textContent = "Both lunch groups";
      const schedule = bellDaySchedule(currentDayInfo?.dayType, easternMinutesNow());
      if (bellDetail) bellDetail.innerHTML = schedule.html;
      spoken = text.groups
        .map((g) => {
          const lunchPart = g.lunch ? `${g.lunch.label} ${g.lunch.times}` : "";
          const classPart = g.classPhase ? `${g.classPhase.label} ${g.classPhase.times}` : "";
          const ordered =
            g.order === "class-first" ? [classPart, lunchPart] : [lunchPart, classPart];
          return `Lunch ${g.track}: ${ordered.filter(Boolean).join(", ")}${
            g.buildings ? `; ${g.buildings}` : ""
          }`;
        })
        .join(". ");
      if (until) spoken += `. ${until}`;
    } else if (isPeriod) {
      if (bellEyebrow) bellEyebrow.textContent = text.eyebrow || "Now";
      const until = paintBellCountdown(text.next, text.title || "Now");
      if (!text.next && bellNext) bellNext.textContent = text.times || "";
      const schedule = bellDaySchedule(currentDayInfo?.dayType, easternMinutesNow());
      if (bellDetail) bellDetail.innerHTML = schedule.html;
      spoken = [text.eyebrow, text.title, text.times, until, schedule.spoken].filter(Boolean).join(". ");
    } else {
      const line = typeof text === "string" ? text : "No bell schedule";
      if (bellEyebrow) bellEyebrow.textContent = "Bell";
      if (bellCountNum) bellCountNum.textContent = "Today";
      if (bellCountUnit) bellCountUnit.hidden = true;
      if (bellNext) bellNext.textContent = line;
      if (bellDetail) bellDetail.innerHTML = "";
      spoken = line;
    }

    bellBubble.classList.toggle("is-lunch", Boolean(isLunchGroups));
    bellBubble.setAttribute("aria-label", `${spoken}. Open full bell schedule`);
  }

  function periodShort(label) {
    const m = String(label || "").match(/(\d+)/);
    return m ? `P${m[1]}` : label || "";
  }

  function timeRange(startMin, endMin) {
    if (endMin <= startMin) return formatMinutes(startMin);
    return `${formatMinutes(startMin)} – ${formatMinutes(endMin)}`;
  }

  function isRangeActive(startMin, endMin, now) {
    if (endMin <= startMin) return now === startMin;
    return now >= startMin && now < endMin;
  }

  /**
   * ERD / PSD single-column schedule section.
   * @param {string} dayType
   * @param {string} title
   * @param {string} blurb
   * @param {number} now
   * @param {boolean} highlightLive
   */
  function buildSpecialDaySection(dayType, title, blurb, now, highlightLive) {
    const rows = bellByDayType.get(dayType) || [];
    if (!rows.length) return "";

    const items = rows
      .map((r) => {
        const isBuses = r.period === "buses" || /buses/i.test(r.label);
        const isLunch =
          !isBuses &&
          (r.period === "lunch" || /lunch|grab/i.test(r.label));
        const active =
          highlightLive && isRangeActive(r.startMin, r.endMin, now);
        const kindClass = isBuses
          ? "is-buses"
          : isLunch
            ? "is-grab-lunch"
            : "";
        const currentClass = active ? "is-current" : "";
        const nowBadge = active
          ? `<span class="sched-now-badge">Now</span>`
          : "";

        return `<article class="sched-block ${kindClass} ${currentClass}" data-sched="${escapeHtml(
          `${dayType}-${r.block}`
        )}">
          <div class="sched-block-top">
            <span class="sched-block-label">${escapeHtml(r.label)}</span>
            ${nowBadge}
          </div>
          <p class="sched-time">${escapeHtml(
            timeRange(r.startMin, r.endMin)
          )}</p>
        </article>`;
      })
      .join("");

    return `<section class="sched-section sched-section-${escapeHtml(
      dayType
    )}" aria-label="${escapeHtml(title)}">
      <div class="sched-section-head">
        <h3 class="sched-section-title">${escapeHtml(title)}</h3>
        <p class="sched-section-blurb">${escapeHtml(blurb)}</p>
      </div>
      ${items}
    </section>`;
  }

  /**
   * Build overview: White/Blue paired blocks, then ERD and PSD sections.
   * @returns {{ html: string, highlightLive: boolean }}
   */
  function buildBellOverviewMarkup() {
    const white = bellByDayType.get("white") || [];
    const blue = bellByDayType.get("blue") || [];
    const erd = bellByDayType.get("erd") || [];
    const psd = bellByDayType.get("psd") || [];

    if (!white.length && !blue.length && !erd.length && !psd.length) {
      return {
        html: `<p class="sched-empty">Bell schedule unavailable</p>`,
        highlightLive: false,
      };
    }

    const now = easternMinutesNow();
    const liveDay = currentDayInfo?.dayType || null;
    const highlightWhiteBlue = liveDay === "white" || liveDay === "blue";
    const highlightErd = liveDay === "erd";
    const highlightPsd = liveDay === "psd";
    const highlightLive =
      highlightWhiteBlue || highlightErd || highlightPsd;

    /** @param {string} block */
    function simpleBlockRows(block) {
      const w = white.find((r) => r.block === block && !r.lunchTrack);
      const b = blue.find((r) => r.block === block && !r.lunchTrack);
      return { w, b };
    }

    /** @param {"A"|"B"} track */
    function lunchTrackRows(track) {
      const wRows = white.filter((r) => r.lunchTrack === track);
      const bRows = blue.filter((r) => r.lunchTrack === track);
      return {
        buildings: (wRows[0] || bRows[0])?.buildings || "",
        wLunch: wRows.find((r) => r.period === "lunch"),
        wClass: wRows.find((r) => r.period !== "lunch"),
        bLunch: bRows.find((r) => r.period === "lunch"),
        bClass: bRows.find((r) => r.period !== "lunch"),
      };
    }

    function periodPairMarkup(whiteLabel, blueLabel) {
      const wShort = periodShort(whiteLabel);
      const bShort = periodShort(blueLabel);
      return `<div class="sched-periods">
        <span class="sched-period">${escapeHtml(wShort)}</span>
        <span class="sched-period-tag is-white" title="White Day">W</span>
        <span class="sched-period-sep">/</span>
        <span class="sched-period">${escapeHtml(bShort)}</span>
        <span class="sched-period-tag is-blue" title="Blue Day">B</span>
      </div>`;
    }

    /**
     * @param {{
     *   key: string,
     *   label: string,
     *   whiteLabel: string,
     *   blueLabel: string,
     *   startMin: number,
     *   endMin: number,
     *   isLunch?: boolean,
     *   buildings?: string,
     *   phases?: { kind: "lunch"|"class", label: string, startMin: number, endMin: number }[]
     * }} section
     */
    function sectionMarkup(section) {
      const active = highlightWhiteBlue
        ? section.phases
          ? section.phases.some((p) =>
              isRangeActive(p.startMin, p.endMin, now)
            )
          : isRangeActive(section.startMin, section.endMin, now)
        : false;
      const lunchClass = section.isLunch ? "is-lunch" : "";
      const currentClass = active ? "is-current" : "";
      const nowBadge = active
        ? `<span class="sched-now-badge">Now</span>`
        : "";

      let body = "";
      if (section.phases && section.phases.length) {
        body = `<div class="sched-lunch-phases">${section.phases
          .map((p) => {
            const phaseActive =
              highlightWhiteBlue && isRangeActive(p.startMin, p.endMin, now);
            const kindClass = p.kind === "lunch" ? "is-lunch" : "is-class";
            const activeClass = phaseActive ? "is-active" : "";
            return `<div class="sched-phase ${kindClass} ${activeClass}">
              <span class="sched-phase-label">${escapeHtml(p.label)}</span>
              <span class="sched-phase-time">${escapeHtml(
                timeRange(p.startMin, p.endMin)
              )}</span>
            </div>`;
          })
          .join("")}</div>`;
      } else {
        body = `<p class="sched-time">${escapeHtml(
          timeRange(section.startMin, section.endMin)
        )}</p>`;
      }

      const buildingsBit = section.buildings
        ? `<p class="sched-buildings">${escapeHtml(section.buildings)}</p>`
        : "";

      return `<article class="sched-block ${lunchClass} ${currentClass}" data-sched="${escapeHtml(
        section.key
      )}">
        <div class="sched-block-top">
          <span class="sched-block-label">${escapeHtml(section.label)}</span>
          ${nowBadge}
        </div>
        ${periodPairMarkup(section.whiteLabel, section.blueLabel)}
        ${buildingsBit}
        ${body}
      </article>`;
    }

    const sections = [];

    if (white.length || blue.length) {
      const b1 = simpleBlockRows("1");
      const b2 = simpleBlockRows("2");
      const b4 = simpleBlockRows("4");
      const lunchA = lunchTrackRows("A");
      const lunchB = lunchTrackRows("B");

      if (b1.w || b1.b) {
        const row = b1.w || b1.b;
        sections.push(
          sectionMarkup({
            key: "block-1",
            label: "Block 1",
            whiteLabel: b1.w?.label || "Period 1",
            blueLabel: b1.b?.label || "Period 5",
            startMin: row.startMin,
            endMin: row.endMin,
          })
        );
      }

      if (b2.w || b2.b) {
        const row = b2.w || b2.b;
        sections.push(
          sectionMarkup({
            key: "block-2",
            label: "Block 2",
            whiteLabel: b2.w?.label || "Period 2",
            blueLabel: b2.b?.label || "Period 6",
            startMin: row.startMin,
            endMin: row.endMin,
          })
        );
      }

      if (lunchA.wLunch || lunchA.wClass || lunchA.bLunch || lunchA.bClass) {
        /** @type {{ kind: "lunch"|"class", label: string, startMin: number, endMin: number }[]} */
        const phases = [];
        const lunchRow = lunchA.wLunch || lunchA.bLunch;
        const classRow = lunchA.wClass || lunchA.bClass;
        if (lunchRow) {
          phases.push({
            kind: "lunch",
            label: "Lunch",
            startMin: lunchRow.startMin,
            endMin: lunchRow.endMin,
          });
        }
        if (classRow) {
          phases.push({
            kind: "class",
            label: `${periodShort(lunchA.wClass?.label || "Period 3")} / ${periodShort(
              lunchA.bClass?.label || "Period 7"
            )}`,
            startMin: classRow.startMin,
            endMin: classRow.endMin,
          });
        }
        const startMin = Math.min(...phases.map((p) => p.startMin));
        const endMin = Math.max(...phases.map((p) => p.endMin));
        sections.push(
          sectionMarkup({
            key: "lunch-a",
            label: "Lunch A group",
            whiteLabel: lunchA.wClass?.label || "Period 3",
            blueLabel: lunchA.bClass?.label || "Period 7",
            startMin,
            endMin,
            isLunch: true,
            buildings: lunchA.buildings,
            phases,
          })
        );
      }

      if (lunchB.wLunch || lunchB.wClass || lunchB.bLunch || lunchB.bClass) {
        /** @type {{ kind: "lunch"|"class", label: string, startMin: number, endMin: number }[]} */
        const phases = [];
        const lunchRow = lunchB.wLunch || lunchB.bLunch;
        const classRow = lunchB.wClass || lunchB.bClass;
        if (classRow) {
          phases.push({
            kind: "class",
            label: `${periodShort(lunchB.wClass?.label || "Period 3")} / ${periodShort(
              lunchB.bClass?.label || "Period 7"
            )}`,
            startMin: classRow.startMin,
            endMin: classRow.endMin,
          });
        }
        if (lunchRow) {
          phases.push({
            kind: "lunch",
            label: "Lunch",
            startMin: lunchRow.startMin,
            endMin: lunchRow.endMin,
          });
        }
        const startMin = Math.min(...phases.map((p) => p.startMin));
        const endMin = Math.max(...phases.map((p) => p.endMin));
        sections.push(
          sectionMarkup({
            key: "lunch-b",
            label: "Lunch B group",
            whiteLabel: lunchB.wClass?.label || "Period 3",
            blueLabel: lunchB.bClass?.label || "Period 7",
            startMin,
            endMin,
            isLunch: true,
            buildings: lunchB.buildings,
            phases,
          })
        );
      }

      if (b4.w || b4.b) {
        const row = b4.w || b4.b;
        sections.push(
          sectionMarkup({
            key: "block-4",
            label: "Block 4",
            whiteLabel: b4.w?.label || "Period 4",
            blueLabel: b4.b?.label || "Period 8",
            startMin: row.startMin,
            endMin: row.endMin,
          })
        );
      }
    }

    const legend =
      white.length || blue.length
        ? `<div class="sched-legend" aria-hidden="true">
      <span class="sched-legend-chip"><span class="sched-legend-swatch is-white"></span> White</span>
      <span class="sched-legend-chip"><span class="sched-legend-swatch is-blue"></span> Blue</span>
    </div>`
        : "";

    const regularBit =
      sections.length > 0
        ? `<section class="sched-section sched-section-regular" aria-label="Regular White and Blue schedule">
      <div class="sched-section-head">
        <h3 class="sched-section-title">Regular Day</h3>
        <p class="sched-section-blurb">White &amp; Blue · 92-minute blocks</p>
      </div>
      ${legend}${sections.join("")}
    </section>`
        : "";

    const erdBit = buildSpecialDaySection(
      "erd",
      "Early Release (ERD)",
      "Same times every ERD · see calendar for dates",
      now,
      highlightErd
    );
    const psdBit = buildSpecialDaySection(
      "psd",
      "Professional Study (PSD)",
      "Same times every PSD · see calendar for dates",
      now,
      highlightPsd
    );

    return {
      html: `${regularBit}${erdBit}${psdBit}`,
      highlightLive,
    };
  }

  function renderBellModalBody() {
    if (!bellModalBody) return;
    const { html } = buildBellOverviewMarkup();
    bellModalBody.innerHTML = html;
  }

  function getModalFocusable() {
    if (!bellModalPanel) return [];
    return [
      ...bellModalPanel.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ),
    ].filter(
      (el) =>
        el instanceof HTMLElement &&
        !el.hasAttribute("disabled") &&
        el.offsetParent !== null
    );
  }

  function openBellModal() {
    if (!bellModal || bellModalOpen) return;
    bellModalOpen = true;
    bellModalReturnFocus = document.activeElement;
    lastModalHighlightMin = easternMinutesNow();
    renderBellModalBody();
    bellModal.classList.add("is-open");
    bellModal.setAttribute("aria-hidden", "false");
    bellBubble?.setAttribute("aria-expanded", "true");
    document.body.classList.add("modal-open");

    // Defer focus until after paint so the dialog is visible to AT.
    window.setTimeout(() => {
      if (!bellModalOpen) return;
      (bellModalClose || bellModalPanel)?.focus();
    }, 30);
  }

  function closeBellModal() {
    if (!bellModal || !bellModalOpen) return;
    bellModalOpen = false;
    bellModal.classList.remove("is-open");
    bellModal.setAttribute("aria-hidden", "true");
    bellBubble?.setAttribute("aria-expanded", "false");
    document.body.classList.remove("modal-open");

    const returnTo = bellModalReturnFocus;
    bellModalReturnFocus = null;
    if (returnTo instanceof HTMLElement) {
      returnTo.focus();
    } else {
      bellBubble?.focus();
    }
  }

  function onBellModalKeydown(event) {
    if (!bellModalOpen) return;

    if (event.key === "Escape") {
      event.preventDefault();
      closeBellModal();
      return;
    }

    if (event.key !== "Tab" || !bellModalPanel) return;

    const focusable = getModalFocusable();
    if (!focusable.length) {
      event.preventDefault();
      bellModalPanel.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !bellModalPanel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function wireBellModal() {
    if (!bellBubble || !bellModal) return;

    bellBubble.addEventListener("click", () => openBellModal());

    bellModal.querySelectorAll("[data-bell-close]").forEach((el) => {
      el.addEventListener("click", () => closeBellModal());
    });

    document.addEventListener("keydown", onBellModalKeydown);
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function mediaStatusPillLabel(status) {
    if (status.tone === "open") return "Open";
    if (status.tone === "soon") return "Wait";
    if (status.tone === "check") return "Check";
    return "Closed";
  }

  function mediaDetailLine(status, focus, nowMin) {
    if (status.tone === "open" && focus) {
      const left = Math.max(1, focus.row.endMin - nowMin);
      return `${left} min left`;
    }
    if (status.tone === "soon" && focus && focus.row.startMin != null) {
      return `Opens ${formatMinutes(focus.row.startMin)}`;
    }
    if (status.tone === "reserved") return "A class has the room";
    return status.title || "Closed";
  }

  function compactClock(min) {
    let hour = Math.floor(min / 60);
    const minute = min % 60;
    hour = hour % 12 || 12;
    return `${hour}:${String(minute).padStart(2, "0")}`;
  }

  function mediaWindowRows(dayType) {
    if (!mediaStatusEngine?.buildWindows) return [];
    const windows = mediaStatusEngine.buildWindows(dayType) || [];
    return windows.filter((row) => {
      const id = String(row.id || "");
      return id === "before" || id.startsWith("lunch-") || id === "after";
    });
  }

  function mediaFocusRow(dayType, nowMin) {
    const rows = mediaWindowRows(dayType).filter(
      (row) => row.kind === "walkin" && row.startMin != null && row.endMin != null
    );
    const current = rows.find((row) => nowMin >= row.startMin && nowMin < row.endMin);
    if (current) return { row: current, active: true };
    const upcoming = rows.find((row) => row.startMin > nowMin);
    if (upcoming) return { row: upcoming, active: false };
    return null;
  }

  function mediaScheduleMarkup(dayType, nowMin) {
    if (dayType === "closed" || dayType === "unknown") return "";
    const rows = mediaWindowRows(dayType);
    if (!rows.length) return "";
    const timed = rows.filter(
      (row) => row.kind === "walkin" && row.startMin != null && row.endMin != null
    );
    const next = timed.find((row) => row.startMin > nowMin);
    return rows
      .map((row) => {
        const hasTime = row.kind === "walkin" && row.startMin != null && row.endMin != null;
        if (!hasTime) {
          return `<div class="fact-row is-off">
      <span class="fact-label">${escapeHtml(row.label)}</span>
      <span class="fact-time">Closed</span>
    </div>`;
        }
        const current = nowMin >= row.startMin && nowMin < row.endMin;
        const isNext = !current && next && row.id === next.id;
        const past = row.endMin <= nowMin;
        const state = current ? " is-active" : isNext ? " is-next" : past ? " is-off" : "";
        const time = `${compactClock(row.startMin)}–${compactClock(row.endMin)}`;
        return `<div class="fact-row${state}">
      <span class="fact-label">${escapeHtml(row.label)}</span>
      <span class="fact-time">${escapeHtml(time)}</span>
    </div>`;
      })
      .join("");
  }

  function mediaCalendarDayType(isoDate) {
    const entry = calendarByDate.get(isoDate);
    if (!entry) return window.flhsMediaCenterStatus.classifyDayType(null);
    return window.flhsMediaCenterStatus.classifyDayType({
      dayType: entry.dayType,
      notes: entry.notes,
    });
  }

  function refreshMediaBubble(date = new Date()) {
    if (!mediaStatusEngine || !mediaBubble) return;
    const parts = easternParts(date);
    const nowMin = easternMinutesNow(date);
    const dayType = mediaCalendarDayType(parts.isoDate);
    const status = mediaStatusEngine.computeStatus(dayType, nowMin, parts.isoDate);
    mediaBubble.dataset.tone = status.tone;
    const focus = mediaFocusRow(dayType, nowMin);
    const schedule = mediaScheduleMarkup(dayType, nowMin);
    if (mediaBubblePill) mediaBubblePill.textContent = mediaStatusPillLabel(status);
    if (mediaBubbleDetail) {
      mediaBubbleDetail.textContent = mediaDetailLine(status, focus, nowMin);
    }
    if (mediaBubbleFacts) mediaBubbleFacts.innerHTML = schedule;
    const windows = mediaWindowRows(dayType)
      .map((row) =>
        row.kind === "walkin" && row.startMin != null && row.endMin != null
          ? `${row.label} ${mediaStatusEngine.formatRange(row.startMin, row.endMin)}`
          : `${row.label} closed`
      )
      .join(", ");
    const why = mediaDetailLine(status, focus, nowMin);
    mediaBubble.setAttribute(
      "aria-label",
      `Media Center: ${mediaStatusPillLabel(status)}. ${why}.${windows ? ` Walk-in hours: ${windows}.` : ""} View full hours.`
    );
  }

  function refreshDay() {
    // Avoid flashing "Not on the calendar" before the CSV map is ready.
    if (!calendarReady) return;

    const parts = easternParts();
    const todayEntry = calendarByDate.get(parts.isoDate) || null;
    // Bell / lunch / period status always tracks *today*.
    const todayInfo = withTesting(
      describeDay(todayEntry, parts.weekday, "Today"),
      parts.isoDate
    );
    currentDayInfo = todayInfo;
    seasonalBrandSub(parts.isoDate, todayEntry);

    // Day-type bubble flips to tomorrow at/after 4:00 PM Eastern.
    if (dayBubbleShowsTomorrow()) {
      const tomorrowParts = easternPartsForOffset(1);
      const tomorrowEntry = calendarByDate.get(tomorrowParts.isoDate) || null;
      renderDayBubble(
        withTesting(
          describeDay(tomorrowEntry, tomorrowParts.weekday, "Tomorrow"),
          tomorrowParts.isoDate
        )
      );
    } else {
      renderDayBubble(todayInfo);
    }
    refreshBellStatus();
    refreshMediaBubble();
  }

  function refreshBellStatus() {
    if (!currentDayInfo) {
      renderStatus("Loading schedule…");
      return;
    }
    renderStatus(resolveStatusText(currentDayInfo));
    if (bellModalOpen) {
      const nowMin = easternMinutesNow();
      if (nowMin !== lastModalHighlightMin) {
        lastModalHighlightMin = nowMin;
        renderBellModalBody();
      }
    }
  }

  function tickClock() {
    const parts = easternParts();
    renderClockBubble(parts);
    maybeClockEggToast(parts);
    const nowMin = easternMinutesNow();
    if (nowMin !== lastMediaRefreshMin) {
      lastMediaRefreshMin = nowMin;
      refreshMediaBubble();
    }
    // Keep bell status in sync at period boundaries without rebuilding the day bubble.
    refreshBellStatus();
  }

  async function loadData() {
    try {
      const [calRes, bellRes, testRes, mediaRes] = await Promise.all([
        fetch(CALENDAR_CSV_URL, { cache: "no-cache" }),
        fetch(BELL_CSV_URL, { cache: "no-cache" }),
        fetch(TESTING_CSV_URL, { cache: "no-cache" }),
        fetch(MEDIA_JSON_URL, { cache: "no-cache" }),
      ]);

      if (!calRes.ok) throw new Error(`Calendar CSV ${calRes.status}`);

      const calText = await calRes.text();
      const calRows = loadCalendarRows(calText);
      calendarByDate = new Map(calRows.map((r) => [r.date, r]));
      calendarReady = true;

      if (bellRes.ok) {
        const bellText = await bellRes.text();
        bellByDayType = groupBellByDayType(loadBellRows(bellText));
      } else {
        console.warn("Bell schedule CSV unavailable:", bellRes.status);
      }

      if (testRes.ok) {
        testingByDate = groupTestingByDate(loadTestingRows(await testRes.text()));
      } else {
        console.warn("Academic testing CSV unavailable:", testRes.status);
        testingByDate = new Map();
      }

      if (mediaRes.ok) {
        mediaCfg = await mediaRes.json();
        mediaStatusEngine = window.flhsMediaCenterStatus.createEngine(mediaCfg, bellByDayType);
      } else {
        console.warn("Media Center config unavailable:", mediaRes.status);
        mediaCfg = null;
        mediaStatusEngine = null;
      }

      refreshDay();
      if (bellModalOpen) renderBellModalBody();
    } catch (err) {
      console.error("Schedule load failed:", err);
      calendarReady = false;
      currentDayInfo = {
        tone: "error",
        exam: false,
        dayType: null,
        notes: "",
        status: "Calendar unavailable",
      };
      renderDayBubble({
        whenLabel: dayBubbleShowsTomorrow() ? "Tomorrow" : "Today",
        letter: "?",
        title: "Calendar unavailable",
        detail: "Check back shortly",
        tone: "error",
        exam: false,
      });
      renderStatus("Calendar unavailable");
    }
  }

  function initAudienceTabs() {
    const bar = document.getElementById("audience-bar");
    if (!bar) return;
    const tabs = [...bar.querySelectorAll("[role='tab']")];
    const panels = tabs
      .map((tab) => document.getElementById(tab.getAttribute("aria-controls") || ""))
      .filter(Boolean);
    if (!tabs.length || panels.length !== tabs.length) return;

    function select(index) {
      tabs.forEach((tab, i) => {
        const on = i === index;
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
        panels[i].hidden = !on;
      });
      const name = tabs[index].dataset.audience || "";
      if (name) {
        try {
          sessionStorage.setItem("flhs-audience", name);
        } catch {
          /* storage can be blocked */
        }
      }
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => select(index));
    });

    bar.addEventListener("keydown", (event) => {
      const current = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
      if (current < 0) return;
      let next = current;
      if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      select(next);
      tabs[next].focus();
    });

    const fromHash = (location.hash || "").replace("#", "");
    let saved = "";
    try {
      saved = sessionStorage.getItem("flhs-audience") || "";
    } catch {
      saved = "";
    }
    const preferred = tabs.findIndex((tab) => tab.dataset.audience === fromHash);
    const remembered = tabs.findIndex((tab) => tab.dataset.audience === saved);
    const initial = preferred >= 0 ? preferred : remembered >= 0 ? remembered : 0;
    select(initial);
  }

  function start() {
    // Clear any stuck scroll lock from a previous modal session / bfcache restore.
    document.body.classList.remove("modal-open");
    document.body.style.removeProperty("touch-action");

    initChristmasTheme();
    initAutumnTheme();
    initJokeGhost();
    initAudienceTabs();
    wireBellModal();
    wireEasterEggs();
    tickClock();
    loadData();

    const clockTimer = setInterval(tickClock, 1000);
    const dayTimer = setInterval(refreshDay, 60_000);

    // Re-check day shortly after midnight Eastern
    window.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (!bellModalOpen) document.body.classList.remove("modal-open");
        tickClock();
        refreshDay();
      }
    });

    window.addEventListener("pageshow", (event) => {
      if (event.persisted && !bellModalOpen) {
        document.body.classList.remove("modal-open");
      }
    });

    window.addEventListener("beforeunload", () => {
      clearInterval(clockTimer);
      clearInterval(dayTimer);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
