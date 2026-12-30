const CHALLENGE_TTL_MS = 10 * 60 * 1000;

export class VerificationChallengeStore {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/issue" && request.method === "PUT") {
      let challenge;
      try {
        challenge = await request.json();
      } catch {
        return Response.json({ ok: false }, { status: 400 });
      }
      const now = Date.now();
      if (!challenge || typeof challenge.userId !== "string" ||
          typeof challenge.displayName !== "string" ||
          !/^VRCB-[0-9A-F]{16}$/.test(challenge.code || "") ||
          !/^[0-9a-f]{64}$/.test(challenge.codeHash || "") ||
          !Number.isSafeInteger(challenge.expiresAt) ||
          challenge.expiresAt <= now || challenge.expiresAt > now + CHALLENGE_TTL_MS)
        return Response.json({ ok: false }, { status: 400 });

      const issued = await this.state.storage.transaction(async storage => {
        const existing = await storage.get("challenge");
        if (existing && existing.expiresAt > Date.now() &&
            existing.userId === challenge.userId &&
            /^VRCB-[0-9A-F]{16}$/.test(existing.code || "")) {
          if (existing.displayName !== challenge.displayName) {
            existing.displayName = challenge.displayName;
            await storage.put("challenge", existing);
          }
          return existing;
        }
        await storage.put("challenge", challenge);
        return challenge;
      });
      await this.state.storage.setAlarm(issued.expiresAt);
      return Response.json({
        ok: true,
        code: issued.code,
        expiresAt: issued.expiresAt,
      });
    }

    if (url.pathname === "/consume" && request.method === "POST") {
      let attempt;
      try {
        attempt = await request.json();
      } catch {
        return Response.json({ ok: false }, { status: 400 });
      }
      let clearAlarm = false;
      const consumed = await this.state.storage.transaction(async storage => {
        const challenge = await storage.get("challenge");
        if (!challenge) return false;
        if (challenge.expiresAt <= Date.now()) {
          await storage.delete("challenge");
          clearAlarm = true;
          return false;
        }
        if (challenge.userId !== attempt?.userId ||
            challenge.displayName !== attempt?.displayName ||
            challenge.codeHash !== attempt?.codeHash)
          return false;
        await storage.delete("challenge");
        clearAlarm = true;
        return true;
      });
      if (clearAlarm) await this.state.storage.deleteAlarm();
      return Response.json({ ok: consumed });
    }

    return Response.json({ ok: false }, { status: 404 });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}
