/** Nachgebautes Passkey-Gerät (ES256, Attestation "none") mit echten Unterschriften, für Tests ohne Browser. */
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";

const sha256 = (d: string | Buffer) => createHash("sha256").update(d).digest();
const b64 = (d: Buffer | string) => Buffer.from(d).toString("base64url");
const head = (major: number, n: number): Buffer => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
const bytes = (d: Buffer) => Buffer.concat([head(2, d.length), d]);
const text = (s: string) => Buffer.concat([head(3, s.length), Buffer.from(s)]);
const int = (n: number) => (n >= 0 ? head(0, n) : head(1, -1 - n));

export class TestAuthenticator {
  readonly id = randomBytes(32);
  counter = 0;
  /** Hat das Gerät die Person geprüft (Fingerabdruck, PIN)? */
  userVerified = true;
  private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  constructor(private readonly origin: string, private readonly rpID: string) {}

  private authData(attested?: Buffer): Buffer {
    const flags = 0x01 | (this.userVerified ? 0x04 : 0) | (attested ? 0x40 : 0);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    return Buffer.concat([sha256(this.rpID), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
  }
  private client(type: string, challenge: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
  }

  register(challenge: string) {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const cose = Buffer.concat([head(5, 5), int(1), int(2), int(3), int(-7), int(-1), int(1), int(-2), bytes(Buffer.from(jwk.x!, "base64url")), int(-3), bytes(Buffer.from(jwk.y!, "base64url"))]);
    const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]);
    const attestation = Buffer.concat([head(5, 3), text("fmt"), text("none"), text("attStmt"), head(5, 0), text("authData"), bytes(this.authData(attested))]);
    return {
      id: b64(this.id), rawId: b64(this.id), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(this.client("webauthn.create", challenge)), attestationObject: b64(attestation), transports: ["internal"] },
    };
  }

  login(challenge: string) {
    this.counter += 1;
    const authData = this.authData();
    const client = this.client("webauthn.get", challenge);
    const signature = createSign("SHA256").update(Buffer.concat([authData, sha256(client)])).sign(this.keys.privateKey);
    return {
      id: b64(this.id), rawId: b64(this.id), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(client), authenticatorData: b64(authData), signature: b64(signature) },
    };
  }
}
