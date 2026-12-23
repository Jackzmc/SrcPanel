import L4D2VPKParser from "./l4d2_vpk.js"
import SourcepawnParser from "./sourcepawn.js"

export interface MetadataParser {
    /**
     * Parse a specific file and return metadata about its content
     * @param filepath path to a file
     */
    parse(filepath: string): Promise<Record<string, any>>
}

const PARSE_MAP: Record<string, MetadataParser> = {
    '.vpk': new L4D2VPKParser(),
    '.sp': new SourcepawnParser()
}

/**
 * Analyzes file to extract metadata about it's contents.
 * 
 * Supports: 
 * * *.vpk (mission info), 
 * * *.sp (plugin's Plugin info)
 * @param filepath 
 * @returns 
 */
export async function getMetadata(filepath: string): Promise<Record<string, any>> {
    const [,ext] = filepath.split("")
        return PARSE_MAP[ext]?.parse(filepath)
}