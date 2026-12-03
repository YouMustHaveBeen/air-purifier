// One Buffer class for the whole app: GramJS checks `instanceof Buffer`, so the global Buffer
// must be the same class the crypto shims return. Imported first in main.js.
import { Buffer } from 'buffer';

globalThis.Buffer = Buffer;
