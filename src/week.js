const ymd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Weeks run Sunday 00:00 to Saturday 23:59:59.999, local time.
function weekRange(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay());
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return { start, end, label: `${ymd(start)} to ${ymd(end)}` };
}

module.exports = { weekRange, ymd };
