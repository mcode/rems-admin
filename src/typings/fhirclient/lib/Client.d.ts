// The pinned CDS Hooks submodule imports this path for its client state type.
// REMS Admin implements the hook endpoints without loading the SMART client.
export default interface CdsHookClient {
  state: {
    serverUrl: string;
    clientId?: string;
    tokenResponse?: {
      access_token?: string;
      token_type?: 'bearer' | 'Bearer';
      expires_in?: number;
      scope?: string;
    };
  };
}
