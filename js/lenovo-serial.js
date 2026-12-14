/* Pull a Lenovo serial out of a messy back-label scan.
   Most FLHS laptops use an 8-character serial starting with R9, PW, or P2.
   A clean serial is returned as-is. Pipe barcodes like RMS|R90Z5BKC|91393
   and long Code 128 labels are searched for that serial. */
(function (root) {
  function clean(value) {
    return String(value || "")
      .toUpperCase()
      .replace(/^\][A-Z][0-9]/, "")
      .replace(/[^A-Z0-9]/g, "");
  }

  function fromLabel(text) {
    const at = text.indexOf("1S");
    if (at === -1) return "";
    const rest = text.slice(at + 2);
    if (rest.length >= 18) return rest.slice(10, 18);
    if (rest.length === 15) return rest.slice(7, 15);
    if (rest.length === 14) return rest.slice(7);
    return "";
  }

  function fleetSerial(text) {
    const rank = { R9: 0, PW: 1, P2: 2, PF: 3, PC: 4, MP: 4, PB: 4 };
    let best = "";
    let bestRank = 99;
    let bestAt = -1;
    for (let i = 0; i <= text.length - 8; i += 1) {
      const score = rank[text.slice(i, i + 2)];
      if (score === undefined) continue;
      if (score < bestRank || (score === bestRank && i > bestAt)) {
        bestRank = score;
        bestAt = i;
        best = text.slice(i, i + 8);
      }
    }
    if (best) return best;
    for (let i = 0; i <= text.length - 10; i += 1) {
      if (text.slice(i, i + 2) === "1H") return text.slice(i, i + 10);
    }
    for (let i = 0; i <= text.length - 9; i += 1) {
      if (text.slice(i, i + 2) === "SP") return text.slice(i, i + 9);
    }
    return "";
  }

  function looksLikeSerial(part) {
    return /^(?:R9|PW|P2|PF|PC|MP|PB)[A-Z0-9]{6}$/.test(part)
      || /^1H[A-Z0-9]{8}$/.test(part)
      || /^SP[A-Z0-9]{7}$/.test(part);
  }

  /* Asset / RMS stickers often encode PREFIX|SERIAL|TAG */
  function fromDelimited(raw) {
    const upper = String(raw || "").toUpperCase();
    if (!/[|\/,;\t]/.test(upper)) return "";
    const parts = upper
      .split(/[|\/,;\t]+/)
      .map((part) => clean(part))
      .filter(Boolean);
    if (parts.length < 2) return "";

    for (const part of parts) {
      if (looksLikeSerial(part)) return part;
    }

    for (const part of parts) {
      const buried = fleetSerial(part);
      if (buried) return buried;
    }

    if (parts.length >= 3) {
      const mid = parts[1];
      if (mid.length >= 7 && mid.length <= 10) return mid;
    }

    return "";
  }

  /* True when a wedge/camera scan looks finished enough to auto-lookup. */
  function isComplete(raw) {
    const value = String(raw || "");
    if (!value.trim()) return false;
    if (/[|\/,;\t]/.test(value)) {
      const parts = value
        .toUpperCase()
        .split(/[|\/,;\t]+/)
        .map((part) => clean(part))
        .filter(Boolean);
      if (parts.length < 3) return false;
      return Boolean(fromDelimited(value)) || parts[1].length >= 7;
    }
    return clean(value).length >= 7;
  }

  function candidates(raw) {
    const marked = String(raw || "")
      .toUpperCase()
      .match(/(?:^|[^A-Z0-9])(?:SERIAL(?:\s*NUMBER)?|S\/N|SN)[:\s#\-]*([A-Z0-9]{7,10})/);
    if (marked) return [clean(marked[1])];

    const delimited = fromDelimited(raw);
    if (delimited) return [delimited];

    const text = clean(raw);
    if (!text) return [];
    if (text.length <= 10) return [text];

    const labeled = fromLabel(text);
    if (labeled) return [labeled];

    const fleet = fleetSerial(text);
    if (fleet) return [fleet];
    if (text.length === 17 || text.length === 20) return [text.slice(-8)];
    if (text.length === 16) return [text.slice(-7)];
    return [text];
  }

  root.flhsLenovoSerial = { clean, candidates, isComplete, fromDelimited };
})(typeof globalThis !== "undefined" ? globalThis : window);
