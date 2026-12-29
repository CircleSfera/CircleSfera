import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CorrelationContext } from '../correlation/correlation.context.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

describe('AllExceptionsFilter', () => {
  const reply = vi.fn();
  const getRequestUrl = vi.fn(() => '/api/v1/analytics/events/batch');
  const getRequestMethod = vi.fn(() => 'POST');
  const eventEmitter = {
    emit: vi.fn(),
  };

  let filter: AllExceptionsFilter;
  let host: ArgumentsHost;

  beforeEach(() => {
    vi.clearAllMocks();
    const httpAdapterHost = {
      httpAdapter: { reply, getRequestUrl, getRequestMethod },
    } as unknown as HttpAdapterHost;
    filter = new AllExceptionsFilter(httpAdapterHost, eventEmitter as never);
    host = {
      switchToHttp: () => ({
        getRequest: () => ({}),
        getResponse: () => ({}),
      }),
    } as ArgumentsHost;
  });

  it('maps CSRF ForbiddenError to 403 without incident event noise', () => {
    const err = Object.assign(new Error('invalid csrf token'), {
      code: 'EBADCSRFTOKEN',
    });

    filter.catch(err, host);

    expect(reply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        statusCode: HttpStatus.FORBIDDEN,
        message: 'Invalid CSRF Token',
        details: null,
      }),
      HttpStatus.FORBIDDEN,
    );
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('emits system.incident event for unexpected non-HttpException 500s', () => {
    filter.catch(new Error('boom'), host);

    expect(reply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ statusCode: HttpStatus.INTERNAL_SERVER_ERROR }),
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'system.incident',
      expect.objectContaining({
        message: 'boom',
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        path: '/api/v1/analytics/events/batch',
        method: 'POST',
      }),
    );
  });

  it('passes errorCode, message and details on, and drops other fields', () => {
    filter.catch(
      new ConflictException({
        errorCode: 'REPORT_ALREADY_CLAIMED',
        message: 'Report is already claimed by another admin',
        details: { assignedAdminId: 'admin-2' },
        code: 'IGNORED',
      }),
      host,
    );

    const body = reply.mock.calls[0][1];
    expect(body).toMatchObject({
      statusCode: HttpStatus.CONFLICT,
      errorCode: 'REPORT_ALREADY_CLAIMED',
      message: 'Report is already claimed by another admin',
      details: { assignedAdminId: 'admin-2' },
    });
    expect(body).not.toHaveProperty('code');
  });

  it.each([
    [new BadRequestException('LINK_INVALID'), 'LINK_INVALID'],
    [new HttpException('POST_NOT_OUT', 400), 'POST_NOT_OUT'],
    [
      new ForbiddenException({ message: 'EMAIL_NOT_VERIFIED' }),
      'EMAIL_NOT_VERIFIED',
    ],
    // A sentence, one word or a list of fields is no code.
    [new BadRequestException('Post not found'), 'HTTP_EXCEPTION'],
    [new BadRequestException('Forbidden'), 'HTTP_EXCEPTION'],
    [new BadRequestException(['name too short']), 'HTTP_EXCEPTION'],
    [new HttpException('nope', 400), 'HTTP_EXCEPTION'],
  ])('takes the code of an error whose message is one: %s', (error, code) => {
    filter.catch(error, host);

    expect(reply.mock.calls[0][1]).toMatchObject({ errorCode: code });
  });

  it('does not emit system.incident event for HttpException 4xx', () => {
    filter.catch(new HttpException('nope', HttpStatus.BAD_REQUEST), host);

    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ statusCode: HttpStatus.BAD_REQUEST }),
      HttpStatus.BAD_REQUEST,
    );
  });

  it('propagates correlationId from active context into response and incident event', () => {
    CorrelationContext.run('cs_incident_test_corr', () => {
      filter.catch(new Error('critical failure'), host);

      expect(reply).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          correlationId: 'cs_incident_test_corr',
        }),
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'system.incident',
        expect.objectContaining({
          message: 'critical failure',
          correlationId: 'cs_incident_test_corr',
        }),
      );
    });
  });
});
