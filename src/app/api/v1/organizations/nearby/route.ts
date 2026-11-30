import { NextRequest } from "next/server"
import { resolveSession } from "@/lib/api-auth"
import prisma from "@/lib/prisma"
import { userNotBlocked } from "@/lib/blocking"
import { notSuspendedWhere } from "@/lib/moderation"
import { invalid, ok, unauthenticated } from "@/lib/v1/envelope"
import { parseImages } from "@/lib/v1/item"
import { BUSINESS_CATEGORY_LABEL } from "@/app/api/v1/organizations/route"
import type { BusinessCategory } from "@/lib/v1/browse-query"
import { ITEM_IMAGES } from "@/lib/item-images"

export const dynamic = "force-dynamic"

/**
 * GET /api/v1/organizations/nearby?lat=&lng=&km= — Market's "Verified shops
 * near you" row (1 Dec 2026, no schema change).
 *
 * Shops have no address of their own, so a shop is as near as its nearest
 * live listing: the listing's pickup point or one of its Safe Hubs, the same
 * rule browse's "Near me" uses. Eligibility matches the spotlight: VERIFIED,
 * at least one AVAILABLE listing that is not taken down, and a backing account
 * that is not deleted, suspended or blocked either way.
 *
 * A bounding box in SQL, then the real circle and the ranking here. Nearest
 * first, ties by name. At most NEARBY_CAP shops.
 */

const NEARBY_CAP = 12
const DEFAULT_KM = 10
const MAX_KM = 50
/** Listings read per shop to find its nearest point. */
const LISTING_SCAN = 20

function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180
  const dLat = (bLat - aLat) * rad
  const dLng = (bLng - aLng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export async function GET(req: NextRequest) {
  const session = await resolveSession()
  if (!session?.user?.id) return unauthenticated()
  const viewerId = session.user.id

  const sp = req.nextUrl.searchParams
  const lat = Number(sp.get("lat"))
  const lng = Number(sp.get("lng"))
  if (!sp.get("lat") || !sp.get("lng") || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return invalid("Send lat and lng.")
  }
  const kmRaw = sp.get("km") ? Number(sp.get("km")) : DEFAULT_KM
  if (!Number.isFinite(kmRaw) || kmRaw <= 0) return invalid("km must be a positive number.")
  const km = Math.min(kmRaw, MAX_KM)

  const dLat = km / 111.32
  const dLng = km / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)))
  const latIn = { gte: lat - dLat, lte: lat + dLat }
  const lngIn = { gte: lng - dLng, lte: lng + dLng }
  const nearListing = {
    status: "AVAILABLE" as const,
    moderationHiddenAt: null,
    OR: [
      { pickupLat: latIn, pickupLng: lngIn },
      { safeZones: { some: { hub: { latitude: latIn, longitude: lngIn } } } },
    ],
  }
  const liveListing = { status: "AVAILABLE" as const, moderationHiddenAt: null }

  const rows = await prisma.organization.findMany({
    where: {
      verificationStatus: "VERIFIED",
      orgUser: {
        is: {
          deletedAt: null,
          ...userNotBlocked(viewerId),
          ...notSuspendedWhere(),
          items: { some: nearListing },
        },
      },
    },
    select: {
      id: true,
      orgUserId: true,
      name: true,
      logoUrl: true,
      bannerUrl: true,
      description: true,
      businessCategory: true,
      orgUser: {
        select: {
          _count: { select: { items: { where: liveListing } } },
          items: {
            where: nearListing,
            select: {
              id: true,
              title: true,
              images: ITEM_IMAGES,
              pickupLat: true,
              pickupLng: true,
              safeZones: { select: { hub: { select: { latitude: true, longitude: true } } } },
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: LISTING_SCAN,
          },
        },
      },
    },
    take: 200,
  })

  const shops = rows
    .map((o) => {
      let best = Infinity
      for (const it of o.orgUser.items) {
        if (it.pickupLat != null && it.pickupLng != null) best = Math.min(best, haversineKm(lat, lng, it.pickupLat, it.pickupLng))
        for (const z of it.safeZones) best = Math.min(best, haversineKm(lat, lng, z.hub.latitude, z.hub.longitude))
      }
      const recent = o.orgUser.items.map((i) => ({ id: i.id, title: i.title, images: parseImages(i.images) }))
      const newest = recent.find((i) => i.images.length > 0) ?? recent[0] ?? null
      return {
        id: o.id,
        orgUserId: o.orgUserId,
        name: o.name,
        logoUrl: o.logoUrl,
        bannerUrl: o.bannerUrl,
        description: o.description,
        businessCategory: o.businessCategory,
        businessCategoryLabel: BUSINESS_CATEGORY_LABEL[o.businessCategory as BusinessCategory],
        availableCount: o.orgUser._count.items,
        distanceKm: Math.round(best * 10) / 10,
        newestListing: newest ? { id: newest.id, title: newest.title, imageUrl: newest.images[0] ?? null } : null,
      }
    })
    .filter((s) => s.distanceKm <= km)
    .sort((a, b) => a.distanceKm - b.distanceKm || a.name.localeCompare(b.name))
    .slice(0, NEARBY_CAP)

  return ok({ shops }, { applied: { lat, lng, km }, cap: NEARBY_CAP })
}
