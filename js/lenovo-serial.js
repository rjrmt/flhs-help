/* Pull a Lenovo serial out of a messy back-label scan.
   Most FLHS laptops use an 8-character serial starting with R9, PW, or P2.
   A clean serial is returned as-is. A long barcode is searched for that serial. */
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

  function candidates(raw) {
    const marked = String(raw || "")
      .toUpperCase()
      .match(/(?:^|[^A-Z0-9])(?:SERIAL(?:\s*NUMBER)?|S\/N|SN)[:\s#\-]*([A-Z0-9]{7,10})/);
    if (marked) return [clean(marked[1])];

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

  root.flhsLenovoSerial = { clean, candidates };
})(typeof globalThis !== "undefined" ? globalThis : window);
