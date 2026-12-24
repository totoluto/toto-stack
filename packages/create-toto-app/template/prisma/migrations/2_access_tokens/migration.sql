-- CreateTable
CREATE TABLE `AccessToken` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `fullAccess` BOOLEAN NOT NULL DEFAULT false,
    `expiresAt` DATETIME(3) NULL,
    `idleDays` INTEGER NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AccessToken_tokenHash_key`(`tokenHash`),
    INDEX `AccessToken_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AccessTokenRole` (
    `tokenId` INTEGER NOT NULL,
    `userRoleId` INTEGER NOT NULL,

    INDEX `AccessTokenRole_userRoleId_idx`(`userRoleId`),
    PRIMARY KEY (`tokenId`, `userRoleId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AccessToken` ADD CONSTRAINT `AccessToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AccessTokenRole` ADD CONSTRAINT `AccessTokenRole_tokenId_fkey` FOREIGN KEY (`tokenId`) REFERENCES `AccessToken`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AccessTokenRole` ADD CONSTRAINT `AccessTokenRole_userRoleId_fkey` FOREIGN KEY (`userRoleId`) REFERENCES `UserRole`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing API keys keep working: same hash, all of the user's roles, no expiry.
INSERT INTO `AccessToken` (`userId`, `name`, `tokenHash`, `fullAccess`)
SELECT `id`, 'API key', `apiKey`, true FROM `User` WHERE `apiKey` IS NOT NULL;

-- DropIndex
DROP INDEX `User_apiKey_key` ON `User`;

-- AlterTable
ALTER TABLE `User` DROP COLUMN `apiKey`;
