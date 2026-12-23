import { readFile } from "node:fs/promises"
import type { MetadataParser } from "./index.js"

const startPattern = new RegExp(/\s*public\s*Plugin\s*:?myinfo\s*=/)
const fieldPattern = new RegExp(/^\s*([a-z]+)\s*=\s*((".*")|([a-zA-Z_]+))/)
const endPattern = new RegExp(/\s*};/)
const definePattern = new RegExp(/#define ([a-zA-Z_]+)\s*([a-zA-Z_0-9]+|".*")?/)

export interface SpInfo {
    name?: string,
    author?: string,
    description?: string,
    version?: string,
    url?: string
}

/**
 * Extracts plugin information (name, author, description, version, url) from the Plugin struct with regex
 */
export default class SourcepawnParser implements MetadataParser {
    async parse(filePath: string): Promise<SpInfo> {
        const content = await readFile(filePath, 'utf-8');
        const lines = content.split(/\r?\n/)
        let foundInfo = false
        const info = {}
        const defines = {}
        for(const line of lines) {
            const defineMatch = line.match(definePattern)
            if(defineMatch) {
                // Parse define value into types
                if(defineMatch[2] && defineMatch[2].startsWith('"') && defineMatch[2].endsWith('"')) {
                    // string "str" -> str
                    defines[defineMatch[1]] = defineMatch[2].substring(1, defineMatch[2].length - 1)
                } else {
                    const number = parseFloat(defineMatch[2])
                    defines[defineMatch[1]] = isNaN(number) ? null : number
                    // parse floats or numbers
                    defines[defineMatch[1]] = parseFloat(defineMatch[2])
                }
            } else if(foundInfo) {
                const match = line.match(fieldPattern)
                if(match) {
                    if(match[3]) {
                        // Matches string "ex: description"
                        info[match[1]] = match[3].substring(1, match[3].length - 1)
                    } else if(match[4]) {
                        // Matches a constant or define, try to find
                        info[match[1]] = defines[match[4]]
                    }
                }
                if(line.match(endPattern)) {
                    break;
                }

            } else {
                const match = line.match(startPattern)
                if(match) {
                    foundInfo = true
                }
            }
        }
        return info
    }

}