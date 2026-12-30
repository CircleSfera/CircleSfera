import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import { TwoFactorCodeDto } from './dto/two-factor-code.dto.js';
import { TwoFactorTurnOffDto } from './dto/two-factor-turn-off.dto.js';
import { TwoFactorService } from './two-factor.service.js';

interface AuthRequest {
  user: { userId: string; email: string; role: string; signInId?: string };
}

// How many codes one address may try a minute, with an open session, to turn
// the second step on or off or to make new recovery codes: as many as signing
// in.
export function codeTriesPerMinute(
  env: NodeJS.ProcessEnv = process.env,
): number {
  return (
    Number(env.THROTTLE_AUTH_LIMIT) ||
    (env.NODE_ENV !== 'production' ? 1000 : 30)
  );
}

@ApiTags('2FA')
@Controller('2fa')
export class TwoFactorController {
  constructor(private readonly twoFactorService: TwoFactorService) {}

  @Post('generate')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate a new 2FA secret and QR code URL' })
  @ApiResponse({ status: 201 })
  async generate(@Req() req: AuthRequest, @Res() res: Response) {
    const { otpauthUrl } =
      await this.twoFactorService.generateTwoFactorAuthenticationSecret({
        id: req.user.userId,
        email: req.user.email,
        signInId: req.user.signInId,
      });

    const qrCodeDataUrl =
      await this.twoFactorService.generateQrCodeDataURL(otpauthUrl);

    return res.json({
      qrCodeDataUrl,
    });
  }

  @Post('turn-on')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: codeTriesPerMinute(), ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Turn on 2FA' })
  @ApiResponse({ status: HttpStatus.OK })
  async turnOn(@Req() req: AuthRequest, @Body() body: TwoFactorCodeDto) {
    // The only time these codes can be read.
    const recoveryCodes =
      await this.twoFactorService.turnOnTwoFactorAuthentication(
        req.user.userId,
        body.twoFactorAuthenticationCode,
        req.user.signInId,
      );
    return { message: '2FA has been turned on successfully', recoveryCodes };
  }

  // Whether it is on and how many recovery codes are left, never the codes.
  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Whether 2FA is on, and recovery codes left' })
  @ApiResponse({ status: HttpStatus.OK })
  async status(@Req() req: AuthRequest) {
    return this.twoFactorService.status(req.user.userId, req.user.signInId);
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: codeTriesPerMinute(), ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Replace the recovery codes with new ones' })
  @ApiResponse({ status: HttpStatus.OK })
  async makeRecoveryCodes(
    @Req() req: AuthRequest,
    @Body() body: TwoFactorCodeDto,
  ) {
    const recoveryCodes = await this.twoFactorService.makeRecoveryCodes(
      req.user.userId,
      body.twoFactorAuthenticationCode,
      req.user.signInId,
    );
    return { recoveryCodes };
  }

  @Post('turn-off')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: codeTriesPerMinute(), ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Turn off 2FA' })
  @ApiResponse({ status: HttpStatus.OK })
  async turnOff(@Req() req: AuthRequest, @Body() body: TwoFactorTurnOffDto) {
    await this.twoFactorService.turnOffTwoFactorAuthentication(
      req.user.userId,
      {
        code: body.twoFactorAuthenticationCode,
        recoveryCode: body.recoveryCode,
      },
      req.user.signInId,
    );
    return { message: '2FA has been turned off successfully' };
  }
}
