const messageTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const messageWeekday = new Intl.DateTimeFormat("en-US", { weekday: "long" });
const messageDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const messageDateWithYear = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function calendarDay(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

export function formatMessageTime(sentAt, today = new Date()) {
  const time = messageTime.format(sentAt);
  if (sentAt.getFullYear() !== today.getFullYear()) {
    return `${messageDateWithYear.format(sentAt)} at ${time}`;
  }

  const daysAgo = calendarDay(today) - calendarDay(sentAt);
  if (daysAgo === 0) return `Today at ${time}`;
  if (daysAgo === 1) return `Yesterday at ${time}`;
  if (daysAgo > 1 && daysAgo < 7) return `${messageWeekday.format(sentAt)} at ${time}`;
  return `${messageDate.format(sentAt)} at ${time}`;
}

export function formatDate(date) {
  const normalized = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).format(normalized);
}

export function formatDateLong(date) {
  if (!date) {
    return "Never";
  }
  const normalized = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(normalized);
}

export function formatRelativeDate(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const diffDays = Math.floor((now - date) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return "Today";
  }
  if (diffDays === 1) {
    return "Yesterday";
  }
  if (diffDays < 7) {
    return date.toLocaleDateString("en-US", { weekday: "short" });
  }

  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatRelativeTime(date) {
  if (!date) {
    return "Never";
  }
  const normalized = date instanceof Date ? date : new Date(date);
  const diffMs = Date.now() - normalized;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) {
    return "a few seconds ago";
  }
  if (diffMins < 60) {
    return `${diffMins} ${diffMins === 1 ? "minute" : "minutes"} ago`;
  }
  if (diffHours < 24) {
    return `${diffHours} ${diffHours === 1 ? "hour" : "hours"} ago`;
  }
  if (diffDays === 1) {
    return "1 day ago";
  }
  if (diffDays < 7) {
    return `${diffDays} days ago`;
  }
  return formatDateLong(date);
}
