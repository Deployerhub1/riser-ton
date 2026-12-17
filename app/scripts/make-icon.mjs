// Generates public/icon-180.png at build time.
// The PNG is embedded as base64 because binary files cannot be pushed
// through our GitHub push tool; this keeps the icon in the repo as text.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ICON_PNG_BASE64 = `
iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAAFKElEQVR4nO3dPW7cShBF4dbDCx07M7wO54KX5cDLMpR7Id6IgwYI
QVKNmz/Furf7fKkFuNk8LM5IQ+np09fPDfjIf9ULgC7iQIg4ECIOhIgDIeJAiDgQIg6EiAMh4kCIOBAiDoSIAyHiQIg4ECIOhIgD
IeJAiDgQIg6EiAOh/6sXUObXz+fxL/7+4yVvJbKe1nk0YVcNjy3SyvxxXNjEe3NXMm0cqU28N2Uls8VxcxPvzVTJPHGUZ/HaHInM
EIdUFq+5J2L/fQ7ZMpr22kYYTw6jrTcdIa6Tw6iM5rbajd/kMN3ozmuEmE0O6zKa2/qdJsflOzt4HVf9v+Vs4rjqDJ08MSLLuIdB
HOfPR9KZkF3YVdTjOHkCbth9/RUeJh3HmX2/edONljpuwg/7lOx1/0+93oz8k+7kOLDRIpeg78rfEP0+h/X+HliJ5shRjMO6jG6O
PuRuK3v3SC2LN6wPR3FyjJPayg/pr/ABrTimfFxg1zqlbi5CcUxZRmfah1Ac47zK6BzXrBLH+OXiuMvd+MpFhodEHCJ7IUVhTyTi
GOc7Njqv9dfHscIN5TWjm0t9HIPmKKNzOZbiOMovDnG1++MxOVwutXEWR+QRB0pUxjE4My0usgOqPvs+jsmBkHocs46NTvzoyuLg
fcq4qr2SnhziF9YllI9ROg7Uqnk0Qe2e8uf3B5fvl29Ci/z18/n+GTPhcyu7fJjF63+SSuRmureV7Avlz++XB2Xs/bIzZF926MaR
au/5zu5D04pxHDvTC/ZREEftq9Ez57i2j/v3TXRyyN6Gk2ger2gcSc5f+kvdXNaKA7ssFMdVF/06w2OhOLAXcSBEHAgRB0LEgRBx
ILRQHFf98H2dH+IvFAf2WiuO8xf9OmOjycah9jnCbJrHWxBH7U8gz1z6tWPj/n0TnRypjp3jpW4o3YpxtP1nesEymnIc2bfhL9+e
R0754JedofmCo/FoQj/x+s+tlKiJ4/uPF6nLRb+DklfxurcVlJOOQ2q6JFE+xrI4ND9vralqr6QnR9O+sM4TPzr1OFCoMg7935iW
Sv/35TE5EPKIY77hYXFExXHwnuWx2v3xmBzN5FIb5HIs9XEY/YmJSxj9CZH6OHZx78Nr/RJxlF8ighT2RCKOtsbNxeiG0qnEsYtj
H45rForD9C/zjjD9e8pCcbRJ+zAto6nFsZd+H/orfODp09fP1Wt468CGSl1w3QRHoTg5DuyR2gU6QRlNM45m3sccZTTN28rm2Pku
3Gi7BT824XMr/QzdvOM6c+tC0pOjnd70GxLRX+Fh6nG0Ky7KpBMgu7CrGMTRXTW3T54PkWXcwyaOlnBfr/qEs0UZzSuONsXrPpcy
muz3OSJGO/shr/WbTY6N3QjxyqIzmxwbr732Wu3GdXJsxEeIaRad6+TYKO++8tpG2E+OjdQIcc+imyeOrjyRObLoZotjc3MlMzWx
mTaOTWolUzaxmT+OzYWVzN3EZqE43vD9UPht1o0D/2T/fQ7kIQ6EiAMh4kCIOBAiDoSIAyHiQIg4ECIOhIgDIeJAKP0p+/KPZs0t
9cfFuZODMrKl7nBiHJRxj7x9zoqDMu6UtNspcVDG/TL2nHcrCBEHQsSBEHEgRBwIEQdCxIEQcSCUEseaDw/WytjzrMlBH3dK2u3E
2wp93CNvn3Nfc9BHttQd5il7hHi3ghBxIEQcCBEHQsSBEHEgRBwIEQdCxIEQcSBEHAgRB0LEgRBxIEQcCBEHQsSBEHEgRBwIEQdC
xIEQcSD0F9/vpWIrWjJMAAAAAElFTkSuQmCC
`.replace(/\s+/g, "");

const outPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "public",
  "icon-180.png",
);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, Buffer.from(ICON_PNG_BASE64, "base64"));
console.log(`Wrote ${outPath}`);
