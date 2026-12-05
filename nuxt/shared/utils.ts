export function isSteamIdSame(a: string, b: string) {
    return (a != null && b != null) 
        && (a === b || a.substring(11) == b.substring(11))
}