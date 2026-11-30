import { NextRequest } from "next/server"
import { resolveSession } from "@/lib/api-auth"
import prisma from "@/lib/prisma"
import { userNotBlocked } from "@/lib/blocking"
import { notSuspendedWhere } from "@/lib/moderation"
import { invalid, ok, unauthenticated } from "@/lib/v1/envelope"
import { parseImages } from "@/lib/v1/item"
import { BUSINESS_CATEGORIES, BUSINESS_CATEGORY_LABEL } from "@/app/api/v1/organizations/route"
import type { BusinessCategory } from "@/lib/v1/browse-query"
import { ITEM_IMAGES } from "@/lib/item-images"

export const dynamic = "force-dynamic"

/**
 * GET /api/v1/organizations/nearby?lat=&lng=&km=&businessCategory= — Market's
 * "Verified shops near you" row (1 Dec 2026, no schema change).
 *
 * EVERY eligible shop, not just the ones in the listings already loaded:
 * VERIFIED, at least one AVAILABLE listing that is not taken down, and a
 * backing account that is not deleted, suspended or blocked either way (the
 * spotlight's rules). `businessCategory` narrows to one shop type.
 *
 * With lat/lng the shops come nearest first, with `distanceKm` to the shop's
 * nearest live listing (its pickup point or one of its Safe Hubs, browse's
 * "Near me" rule; shops have no address of their own). A shop with no located
 * listing goes last with a null distance. `km`, when sent, drops shops
 * farther than that. Without lat/lng: by name, distance null.
 */

const NEARBY_CAP = 30
const MAX_KM = 200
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
  const hasPoint = !!sp.get("lat") && !!sp.get("lng")
  const lat = Number(sp.get("lat"))
  const lng = Number(sp.get("lng"))
  if (hasPoint && (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)) {
    return invalid("lat and lng must be coordinates.")
  }
  const kmRaw = sp.get("km")
  const km = kmRaw ? Math.min(Number(kmRaw), MAX_KM) : null
  if (km !== null && (!Number.isFinite(km) || km <= 0)) return invalid("km must be a positive number.")
  const typeRaw = sp.get("businessCategory")
  if (typeRaw && !(BUSINESS_CATEGORIES as readonly string[]).includes(typeRaw)) {
    return invalid(`"${typeRaw}" is not a business category.`)
  }

  const liveListing = { status: "AVAILABLE" as const, moderationHiddenAt: null }

  const rows = await prisma.organization.findMany({
    where: {
      verificationStatus: "VERIFIED",
      ...(typeRaw ? { businessCategory: typeRaw as BusinessCategory } : {}),
      orgUser: {
        is: {
          deletedAt: null,
          ...userNotBlocked(viewerId),
          ...notSuspendedWhere(),
          items: { some: liveListing },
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
            where: liveListing,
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
    orderBy: { name: "asc" },
    take: 300,
  })

  const shops = rows
    .map((o) => {
      let best = Infinity
      if (hasPoint) {
        for (const it of o.orgUser.items) {
          if (it.pickupLat != null && it.pickupLng != null) best = Math.min(best, haversineKm(lat, lng, it.pickupLat, it.pickupLng))
          for (const z of it.safeZones) best = Math.min(best, haversineKm(lat, lng, z.hub.latitude, z.hub.longitude))
        }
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
        distanceKm: Number.isFinite(best) ? Math.round(best * 10) / 10 : null,
        newestListing: newest ? { id: newest.id, title: newest.title, imageUrl: newest.images[0] ?? null } : null,
      }
    })
    .filter((s) => km === null || (s.distanceKm !== null && s.distanceKm <= km))
    .sort((a, b) =>
      a.distanceKm === b.distanceKm ? a.name.localeCompare(b.name)
        : a.distanceKm === null ? 1 : b.distanceKm === null ? -1 : a.distanceKm - b.distanceKm,
    )
    .slice(0, NEARBY_CAP)

  return ok(
    { shops },
    { applied: { lat: hasPoint ? lat : null, lng: hasPoint ? lng : null, km, businessCategory: typeRaw ?? null }, cap: NEARBY_CAP },
  )
}
