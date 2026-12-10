import { existsSync, readdirSync, statSync } from "node:fs"
import { extname, join } from "node:path"

const PHOTO = /\.(jpe?g|jfif|png|webp|avif|heic|heif)$/i

/**
 * The photos the arguments name: a file as is, a folder as every photo in it.
 * A folder with no photo in it says so, and what IS in it, instead of
 * silently giving nothing.
 */
export function photoFiles(args: string[]): string[] {
  return args.flatMap((a) => {
    if (!(existsSync(a) && statSync(a).isDirectory())) return [a]
    const all = readdirSync(a).filter((n) => !statSync(join(a, n)).isDirectory())
    const photos = all.filter((n) => PHOTO.test(n))
    if (photos.length === 0) {
      const kinds = [...new Set(all.map((n) => extname(n).toLowerCase() || "(no extension)"))]
      console.log(`${a}: no photos in this folder (${all.length === 0 ? "it is empty" : `${all.length} other files: ${kinds.join(", ")}`}). Photos must end in .jpg, .jpeg, .jfif, .png, .webp, .avif or .heic.`)
    }
    return photos.map((n) => join(a, n))
  })
}
