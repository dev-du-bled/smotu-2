const RETURN_ORIGIN = "https://smotu.invalid";

export function authReturnPath(value: string | null): string | null {
  if (!value?.startsWith("/") || value.startsWith("//")) {
    return null;
  }

  try {
    const url = new URL(value, RETURN_ORIGIN);
    if (url.origin === RETURN_ORIGIN && !url.pathname.startsWith("//")) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    return null;
  }

  return null;
}
