import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';

// Controllers the route inventory (route-access.spec) must find although
// nothing in their file name says what they are: one with a route inherited
// from a base class, and one mounted through a dynamic module. Never part of
// the application.

abstract class FixtureBase {
  @Get('inherited')
  inherited() {
    return 'open, from the base class';
  }
}

@Controller('fixture')
export class OddlyNamedFixture extends FixtureBase {
  @Get('own')
  own() {
    return 'open';
  }

  @Get('safe')
  @UseGuards(JwtAuthGuard)
  safe() {
    return 'with a session';
  }
}

@Controller('fixture-inner')
export class InnerFixture {
  @Get('mounted')
  mounted() {
    return 'open, through a dynamic module';
  }
}

@Module({})
class InnerFixtureModule {}

@Module({
  imports: [{ module: InnerFixtureModule, controllers: [InnerFixture] }],
  controllers: [OddlyNamedFixture],
})
export class RouteAccessFixtureModule {}
