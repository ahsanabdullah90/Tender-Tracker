import type { DomainTrack, PortalHealth } from '../../../shared/types';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { apiMutate } from '../../utils/apiClient';
import { errorMessageOf, type ToastApi } from '../../ui';

export interface SourceActionDeps {
  tracks: DomainTrack[];
  selectedTrack: string;
  setSelectedTrack: (track: string) => void;
  fetchTenders: () => Promise<void>;
  fetchTracks: () => Promise<void>;
  fetchPortals: () => Promise<void>;
  fetchKpis: () => Promise<void>;
  fetchCorrigenda: () => Promise<void>;
  toast: ToastApi;
}

export interface NewPortalInput {
  portal_name: string;
  tenders_url: string;
  base_url?: string;
  category?: string;
  tier?: string;
  access_mode?: string;
  login_url?: string;
}

export interface TrackInput {
  id?: string;
  name: string;
  positive_keywords: string[];
  negative_keywords: string[];
}

/**
 * Keyword domain, portal, verification-browser and data-reset actions used by the Portals,
 * Keywords and Settings pages. Errors that a dialog shows inline are rethrown; the rest
 * become toasts.
 */
export function useSourceActions(deps: SourceActionDeps) {
  const { tracks, selectedTrack, setSelectedTrack, toast } = deps;
  const { fetchTenders, fetchTracks, fetchPortals, fetchKpis, fetchCorrigenda } = deps;

  const launchHitl = async (portalId: string) => {
    try {
      const data = await apiMutate<{
        success?: boolean;
        message?: string;
        isHeadlessFallback?: boolean;
        portalUrl?: string;
      }>(`/api/portals/${portalId}/hitl-launch`, 'POST');
      if (data.success === false) {
        toast.error("Couldn't open the verification browser", data.message);
        return;
      }
      if (data.isHeadlessFallback && isSafeHttpUrl(data.portalUrl)) {
        window.open(data.portalUrl, '_blank', 'noopener,noreferrer');
      }
      // Say what happened: the window can open behind this one, so a silent click looks broken.
      toast.info(
        data.isHeadlessFallback ? 'Verify the portal in your browser' : 'Verification browser opened',
        data.message
      );
    } catch (err) {
      console.error('HITL launch error:', err);
      toast.error("Couldn't open the verification browser", errorMessageOf(err));
    }
  };

  const verifyHitl = async (portalId: string) => {
    try {
      await apiMutate(`/api/portals/${portalId}/hitl-verify`, 'POST');
      void fetchPortals();
      void fetchKpis();
    } catch (err) {
      console.error('HITL verify error:', err);
      toast.error("Couldn't confirm the portal verification", errorMessageOf(err));
    }
  };

  const saveTrack = async (track: TrackInput) => {
    const prevTrack = track.id ? tracks.find(t => t.id === track.id) : undefined;
    // Errors are rethrown so the Keywords dialog stays open and shows them inline (no duplicate toast).
    try {
      await apiMutate('/api/tracks', 'POST', track);
    } catch (err) {
      console.error('Failed to save track:', err);
      throw err;
    }
    if (prevTrack && selectedTrack === prevTrack.name && prevTrack.name !== track.name) {
      setSelectedTrack(track.name);
    }
    void fetchTracks();
    void fetchTenders();
    void fetchKpis();
    toast.success(track.id ? 'Domain updated' : 'Domain added', track.name);
  };

  const deleteTrack = async (id: string) => {
    const deletedTrack = tracks.find(t => t.id === id);
    try {
      await apiMutate(`/api/tracks/${id}`, 'DELETE');
    } catch (err) {
      console.error('Failed to delete track:', err);
      throw err;
    }
    void fetchTracks();
    if (deletedTrack && selectedTrack === deletedTrack.name) {
      setSelectedTrack('All');
    }
    void fetchTenders();
    void fetchKpis();
    toast.success('Domain deleted', deletedTrack?.name);
  };

  const clearDatabase = async (unreviewedOnly: boolean) => {
    try {
      await apiMutate('/api/tenders/clear', 'POST', { unreviewedOnly });
      await Promise.all([fetchTenders(), fetchKpis(), fetchCorrigenda()]);
    } catch (err) {
      console.error('Failed to clear database:', err);
      throw err;
    }
  };

  const addPortal = async (portal: NewPortalInput): Promise<boolean> => {
    try {
      await apiMutate('/api/portals', 'POST', portal);
      void fetchPortals();
      void fetchKpis();
      return true;
    } catch (err) {
      console.error('Failed to add portal:', err);
      throw err;
    }
  };

  const deletePortal = async (portalId: string, options?: { removeUnreviewedTenders?: boolean }): Promise<boolean> => {
    try {
      if (options?.removeUnreviewedTenders) {
        await apiMutate(`/api/portals/${portalId}`, 'DELETE', { removeUnreviewedTenders: true });
      } else {
        await apiMutate(`/api/portals/${portalId}`, 'DELETE');
      }
      void fetchPortals();
      void fetchKpis();
      void fetchTenders();
      return true;
    } catch (err) {
      console.error('Failed to delete portal:', err);
      return false;
    }
  };

  const updatePortal = async (portalId: string, updates: Partial<PortalHealth>): Promise<boolean> => {
    try {
      await apiMutate(`/api/portals/${portalId}`, 'PUT', updates);
      void fetchPortals();
      void fetchKpis();
      void fetchTenders();
      return true;
    } catch (err) {
      console.error('Failed to update portal:', err);
      throw err;
    }
  };

  return { launchHitl, verifyHitl, saveTrack, deleteTrack, clearDatabase, addPortal, deletePortal, updatePortal };
}
