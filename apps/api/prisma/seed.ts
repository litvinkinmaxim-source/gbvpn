/** Seed the GB packages. Prices are Stars (XTR); margin note: keep price/GB
 *  above the ~$0.01-0.03/GB all-in server cost at current VPS tariffs. */
import { PrismaClient } from '@prisma/client';
import { gbToBytes } from '@gbvpn/shared';

const prisma = new PrismaClient();

const packages = [
  { code: 'gb-3', title: '3 ГБ', gb: 3, bonusPercent: 0, priceStars: 18 },
  { code: 'gb-10', title: '10 ГБ', gb: 10, bonusPercent: 5, priceStars: 50 },
  { code: 'gb-30', title: '30 ГБ', gb: 30, bonusPercent: 10, priceStars: 130 },
  { code: 'gb-100', title: '100 ГБ', gb: 100, bonusPercent: 15, priceStars: 380 },
];

async function main() {
  for (const [i, p] of packages.entries()) {
    await prisma.package.upsert({
      where: { code: p.code },
      update: {
        title: p.title,
        gbBytes: gbToBytes(p.gb),
        bonusPercent: p.bonusPercent,
        priceStars: p.priceStars,
        active: true,
        sort: i,
      },
      create: {
        code: p.code,
        title: p.title,
        gbBytes: gbToBytes(p.gb),
        bonusPercent: p.bonusPercent,
        priceStars: p.priceStars,
        sort: i,
      },
    });
  }
  console.log(`seeded ${packages.length} packages`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });