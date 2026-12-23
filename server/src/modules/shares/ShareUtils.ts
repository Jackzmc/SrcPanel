import { AddonWorkshopInfo, WorkshopItem } from '@srcpanel/common/Share';

export function serializeWorkshopItem(item: WorkshopItem): AddonWorkshopInfo {
    return {
      deleted: item.title === undefined,
      title: item.title,
      filesize: item.file_size,
      fileUrl: item.file_url,
      previewUrl: item.preview_url,
      description: item.description,
      lastUpdated: item.time_updated,
      publishedfileid: Number(item.publishedfileid)
    }
}
