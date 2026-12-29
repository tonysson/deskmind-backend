import sharp from "sharp";
import { ValidationError } from "../errors.js";

export interface NormalizedImage {
  content: Buffer; // toujours du WebP
  width: number;
  height: number;
}

const MAX_SIDE = 2_000; // au-delà, une capture n'est pas plus lisible, seulement plus lourde
const MAX_PIXELS = 50_000_000; // un petit fichier peut cacher une image géante, qui remplirait la mémoire en s'ouvrant

// Les premiers octets disent le vrai format. Le nom du fichier et le type annoncé par le navigateur ne prouvent rien.
function isSupported(bytes: Buffer): boolean {
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const webp = bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
  return png || jpeg || webp; // pas de SVG : c'est du texte, qui peut contenir un script
}

// 9.2a : on ne garde JAMAIS le fichier reçu. On en redessine un neuf, qui ne contient que les pixels :
// sans la position GPS ni l'appareil (données cachées des photos), et sans rien de caché derrière l'image.
export async function normalizeImage(bytes: Buffer): Promise<NormalizedImage> {
  if (!isSupported(bytes)) throw new ValidationError("Seules les images PNG, JPEG et WebP sont acceptées");
  try {
    const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
      .rotate() // une photo de téléphone est souvent couchée : on la redresse avant de perdre cette information
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 }) // assez fin pour que les petits textes d'une capture restent lisibles
      .toBuffer({ resolveWithObject: true });
    return { content: data, width: info.width, height: info.height };
  } catch {
    throw new ValidationError("Cette image est abîmée ou trop grande");
  }
}