export function isSteamIdSame(a: string, b: string) {
    if(a == null || b == null) return null
    return a === b || a.substring(11) == b.substring(11)
}