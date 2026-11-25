function ports(env = process.env) {
  const frontend = Number(env.TASK_RUNNER_FRONTEND_PORT || 5173);
  const backend = Number(env.TASK_RUNNER_BACKEND_PORT || 4500);
  if (![frontend, backend].every((p) => Number.isSafeInteger(p) && p > 1024 && p < 65536) || frontend === backend) {
    throw new Error('Evidence ports must be distinct integers between 1025 and 65535');
  }
  return { frontend, backend };
}
module.exports = { ports };
