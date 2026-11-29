import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import appConfig from '../config/env.js';

let _roomService: RoomServiceClient | null = null;

function getRoomService(): RoomServiceClient {
  if (!_roomService) {
    const url = appConfig.livekitUrl;
    const key = appConfig.livekitApiKey;
    const secret = appConfig.livekitApiSecret;

    if (!url || !key || !secret) {
      throw new Error('LiveKit env variables missing: LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET');
    }

    const host = url.replace('wss://', 'https://').replace('ws://', 'http://');
    _roomService = new RoomServiceClient(host, key, secret);
  }
  return _roomService;
}

export async function deleteRoom(roomName: string): Promise<void> {
  try {
    await getRoomService().deleteRoom(roomName);
    console.log(`LiveKit room deleted: ${roomName}`);
  } catch (err: any) {
    console.warn(`Failed to delete LiveKit room ${roomName}:`, err?.message);
  }
}

export async function createLiveKitTokens(sessionId: string, userAId: string, userBId: string) {
  const roomName = `tiloch-${sessionId}`;

  const [tokenA, tokenB] = await Promise.all([
    generateToken(roomName, userAId),
    generateToken(roomName, userBId),
  ]);

  return {
    roomName,
    wsUrl: appConfig.livekitUrl,
    tokenA,
    tokenB,
  };
}

/**
 * Must outlive the longest possible session. The stale-session sweeper in
 * socketService only ends `active` sessions after 3 hours, so a 1h TTL expired
 * mid-call with no refresh path and dropped the audio.
 */
const TOKEN_TTL = '4h';

async function generateToken(roomName: string, userId: string): Promise<string> {
  const key = appConfig.livekitApiKey;
  const secret = appConfig.livekitApiSecret;

  const token = new AccessToken(key, secret, {
    identity: String(userId),
    ttl: TOKEN_TTL,
  });

  token.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return await token.toJwt();
}
