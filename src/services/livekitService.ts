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
  const roomName = `suhbatdosh-${sessionId}`;

  const tokenA = await generateToken(roomName, userAId);
  const tokenB = await generateToken(roomName, userBId);

  return {
    roomName,
    wsUrl: appConfig.livekitUrl,
    tokenA,
    tokenB,
  };
}

async function generateToken(roomName: string, userId: string): Promise<string> {
  const key = appConfig.livekitApiKey;
  const secret = appConfig.livekitApiSecret;

  const token = new AccessToken(key, secret, {
    identity: String(userId),
    ttl: '1h',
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
