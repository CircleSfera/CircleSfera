import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PaginationDto } from '../common/dto/pagination.dto.js';
import { CreateTicketDto } from './dto/create-ticket.dto.js';
import { RateTicketDto } from './dto/rate-ticket.dto.js';
import { RequesterMessageDto } from './dto/requester-message.dto.js';
import { HelpdeskRequestsService } from './helpdesk-requests.service.js';

// What a requester does: the identity and the email come from the session,
// never from the form.
@Controller('support')
export class HelpdeskRequesterController {
  constructor(
    @Inject(HelpdeskRequestsService)
    private readonly requests: HelpdeskRequestsService,
  ) {}

  @Post('tickets')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 201 })
  async createTicket(
    @CurrentUser() user: CurrentUserData,
    @Body() createTicketDto: CreateTicketDto,
  ) {
    return this.requests.createTicket({
      ...createTicketDto,
      email: user.email,
      userId: user.userId,
    });
  }

  // The tickets of who is signed in.
  @Get('tickets')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async listMyTickets(
    @CurrentUser() user: CurrentUserData,
    @Query() query: PaginationDto,
  ) {
    return this.requests.listMyTickets(
      user.userId,
      query.page ?? 1,
      query.limit ?? 20,
    );
  }

  // One of their tickets, with its public messages.
  @Get('tickets/:id')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async getMyTicket(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
  ) {
    return this.requests.getMyTicket(user.userId, id);
  }

  @Post('tickets/:id/messages')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 201 })
  async replyToMyTicket(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() dto: RequesterMessageDto,
  ) {
    return this.requests.replyToMyTicket(user.userId, id, dto);
  }

  // Whether the answer of one of their solved tickets was good or bad.
  @Put('tickets/:id/rating')
  @UseGuards(JwtAuthGuard)
  @ApiResponse({ status: 200 })
  async rateMyTicket(
    @CurrentUser() user: CurrentUserData,
    @Param('id') id: string,
    @Body() dto: RateTicketDto,
  ) {
    return this.requests.rateMyTicket(user.userId, id, dto);
  }
}
