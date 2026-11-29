/**
 * Map OpenAI / network failures to short Japanese messages for the UI.
 */
function explainOpenAiError(err) {
  const raw = err && (err.message || String(err));
  const status = err && (err.status || err.statusCode);
  const code = err && (err.code || err.cause?.code);
  const name = err && err.name;
  const lower = String(raw || "").toLowerCase();

  if (
    name === "APIConnectionError" ||
    lower.includes("connection error") ||
    lower.includes("fetch failed") ||
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "ECONNRESET" ||
    code === "CERT_HAS_EXPIRED" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    return [
      "OpenAI に接続できませんでした（ネットワーク）。",
      "インターネット接続、VPN、ファイアウォール、プロキシを確認してください。",
      "ブラウザで https://platform.openai.com が開けるかも確認してください。",
    ].join(" ");
  }

  if (status === 401 || lower.includes("incorrect api key") || lower.includes("invalid api key")) {
    return "APIキーが無効です。設定タブで正しいキーを保存し直してください。";
  }

  if (status === 429 || lower.includes("rate limit") || lower.includes("quota")) {
    return "利用上限または混雑です。OpenAI の Billing / Usage を確認し、しばらくして再試行してください。";
  }

  if (status === 413 || lower.includes("maximum content size")) {
    return "音声ファイルが大きすぎます。無音短縮後も大きい場合は、より短いファイルで試してください。";
  }

  if (raw && raw.includes("Error invoking remote method")) {
    const m = raw.match(/Error: (.+)$/s);
    if (m) return explainOpenAiError({ message: m[1] });
  }

  return raw || "不明なエラーです";
}

module.exports = { explainOpenAiError };
