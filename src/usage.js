// Only explicit provider timestamps/durations are suitable for scheduling a reminder.
function usageDetails(output, now = Date.now()) {
  const message = output.split(/\r?\n/).filter((s) => /limit|quota|reset|retry after|try again/i.test(s)).join('\n').slice(-1500);
  const epoch = /(?:limit reached\s*\||["']?(?:resets_at|reset_at|resetsAt)["']?\s*[:=]\s*["']?)(\d{10,13})/i.exec(message);
  const iso = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/i.exec(message);
  const duration = /(?:resets? in|retry after|try again in)\s+(?:(\d+)\s*(?:h(?:ours?)?)\s*)?(?:(\d+)\s*(?:m(?:in(?:utes?)?)?)\s*)?(?:(\d+)\s*s(?:ec(?:onds?)?)?)?/i.exec(message);
  let reset = epoch ? Number(epoch[1]) * (epoch[1].length === 10 ? 1000 : 1) : iso ? Date.parse(iso[0]) : NaN;
  if (!Number.isFinite(reset) && duration && duration.slice(1).some(Boolean)) {
    reset = now + (Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0)) * 1000;
  }
  return { message, resetAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null };
}

class UsageLimitError extends Error {
  constructor(engine, output, logPath) {
    super(`${engine} reached its usage limit`);
    this.name = 'UsageLimitError';
    const details = usageDetails(output);
    Object.assign(this, { engine, logPath, resetAt: details.resetAt, providerMessage: details.message });
  }
}

module.exports = { usageDetails, UsageLimitError };
