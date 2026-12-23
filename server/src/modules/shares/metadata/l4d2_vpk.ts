import VPK from '@lowly1337/vpk';
import ValveKV from 'valve-kv';
import type { MetadataParser } from './index.js';

export interface L4D2VPKResult {
    chapterIds: string[] | undefined
}

/**
 * Extracts chapter ids from vpk's mission file
 * @param filepath 
 */
export default class L4D2VPKParser implements MetadataParser {
    getChapterIds(filepath: string): L4D2VPKResult['chapterIds'] {
        const vpk = new VPK(filepath)
        vpk.load()
        // We don't know what the mission file's name is,
        // so we just grab the first file in missions/
        for(const filepath of vpk.files) {
            if(filepath.startsWith("missions")) {
                const missionData = vpk.getFile(filepath)
                const root = ValveKV.deserialize(missionData.toString('utf-8'))
                // Traverse path
                const mission = root["mission"]
                if(!mission) return
                const modes = mission["modes"]
                if(!modes) return
                const chapters = modes["coop"]
                if(!chapters) return

                // Sort chapter entries (keys are chapter #) ascendingly
                // { "1": { Map: "...", ... }} -> chapters[1].Map
                const sorted = Object.entries(chapters)
                    .sort(([k1, v1],[k2,v2]) => Number(k1) - Number(k2))
                    .map(([_, v]) => v)
                    .map((v: any) => v.Map)
                return sorted
            }
        }
        return undefined
    }


    async parse(filepath: string): Promise<L4D2VPKResult> {
        return {
            chapterIds: this.getChapterIds(filepath)
        }
    }
}